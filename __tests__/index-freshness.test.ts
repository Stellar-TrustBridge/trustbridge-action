/**
 * Integration tests for Issue #1078 — wire freshness.ts into run() so
 * check_ledger_freshness probes Horizon once per run, warns or fails per
 * ledger_freshness_fail_on_stale, and records freshness in the Job Summary.
 */
import * as core from '@actions/core';
import * as horizon from '../src/horizon';
import * as freshness from '../src/freshness';
import * as metrics from '../src/metrics';
import { formatJobSummaryMarkdown } from '../src/summary';
import { run } from '../src/index';

jest.mock('@actions/core');
jest.mock('@actions/github', () => ({
  context: {
    eventName: 'workflow_dispatch',
    payload: {},
    repo: { owner: 'o', repo: 'r' },
  },
  getOctokit: jest.fn(),
}));
jest.mock('../src/horizon', () => ({
  ...jest.requireActual('../src/horizon'),
  fetchAccount: jest.fn(),
}));
jest.mock('../src/freshness', () => ({
  ...jest.requireActual('../src/freshness'),
  checkLedgerFreshness: jest.fn(),
}));

const VALID_ADDRESS = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const USDC_ISSUER = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';

const FUNDED_ACCOUNT = {
  id: VALID_ADDRESS,
  account_id: VALID_ADDRESS,
  subentry_count: 1,
  balances: [
    {
      asset_type: 'native',
      balance: '10.0000000',
      buying_liabilities: '0.0000000',
      selling_liabilities: '0.0000000',
    },
    {
      asset_type: 'credit_alphanum4',
      asset_code: 'USDC',
      asset_issuer: USDC_ISSUER,
      balance: '50.0000000',
      buying_liabilities: '0.0000000',
      selling_liabilities: '0.0000000',
      is_authorized: true,
    },
  ],
};

function mockInputs(inputs: Record<string, string>): void {
  (core.getInput as jest.Mock).mockImplementation((name: string) => inputs[name] ?? '');
}

function getOutput(name: string): string | undefined {
  const calls = (core.setOutput as jest.Mock).mock.calls as Array<[string, string]>;
  const match = [...calls].reverse().find(([k]) => k === name);
  return match?.[1];
}

describe('run() wires check_ledger_freshness and Job Summary reporting (Issue #1078)', () => {
  let summarySpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    (horizon.fetchAccount as jest.Mock).mockResolvedValue(FUNDED_ACCOUNT);
    summarySpy = jest.spyOn(metrics, 'writeJobSummary').mockResolvedValue(undefined);
  });

  afterEach(() => {
    summarySpy.mockRestore();
  });

  const baseInputs = {
    github_token: 'ghs_test',
    stellar_address_input: VALID_ADDRESS,
    asset_code: 'USDC',
    asset_issuer: USDC_ISSUER,
    horizon_url: 'https://horizon.stellar.org',
    fail_on_missing: 'false',
    posting_mode: 'off',
  };

  it('happy path: probes Horizon root once when enabled, runs account checks, and includes freshness in Job Summary', async () => {
    (freshness.checkLedgerFreshness as jest.Mock).mockResolvedValue({
      fresh: true,
      status: 'ok',
      lagSeconds: 4.5,
      latestLedger: 5123456,
      message: 'Horizon is fresh: latest ledger closed 4.5s ago (threshold: 30s, ledger #5123456).',
    });

    mockInputs({
      ...baseInputs,
      check_ledger_freshness: 'true',
      max_ledger_lag_seconds: '30',
      ledger_freshness_fail_on_stale: 'true',
    });

    await run();

    expect(freshness.checkLedgerFreshness).toHaveBeenCalledTimes(1);
    expect(freshness.checkLedgerFreshness).toHaveBeenCalledWith(
      'https://horizon.stellar.org',
      expect.objectContaining({ maxLagSeconds: 30 }),
    );
    expect(horizon.fetchAccount).toHaveBeenCalledTimes(1);
    expect(core.setFailed).not.toHaveBeenCalled();

    expect(summarySpy).toHaveBeenCalledTimes(1);
    const report = summarySpy.mock.calls[0][0] as metrics.JobSummaryReport;
    expect(report.ledgerFreshness).toMatchObject({
      status: 'ok',
      lagSeconds: 4.5,
      latestLedger: 5123456,
    });
    const rendered = formatJobSummaryMarkdown(report).markdown;
    expect(rendered).toContain('| Ledger freshness | ok (lag: 4.5s, ledger #5123456) |');
  });

  it('does not probe Horizon root when check_ledger_freshness is false', async () => {
    mockInputs({
      ...baseInputs,
      check_ledger_freshness: 'false',
    });

    await run();

    expect(freshness.checkLedgerFreshness).not.toHaveBeenCalled();
    expect(horizon.fetchAccount).toHaveBeenCalledTimes(1);
  });

  it('failure path (warn mode): warns on stale Horizon, still runs account checks, and surfaces stale freshness in Job Summary', async () => {
    (freshness.checkLedgerFreshness as jest.Mock).mockResolvedValue({
      fresh: false,
      reason: 'stale',
      status: 'stale',
      lagSeconds: 185.2,
      latestLedger: 5123000,
      message: 'Horizon appears stale: latest ledger was closed 185.2s ago (threshold: 60s).',
    });

    mockInputs({
      ...baseInputs,
      check_ledger_freshness: 'true',
      max_ledger_lag_seconds: '60',
      ledger_freshness_fail_on_stale: 'false',
    });

    await run();

    expect(core.warning).toHaveBeenCalledWith(expect.stringContaining('Horizon appears stale'));
    expect(horizon.fetchAccount).toHaveBeenCalledTimes(1);
    expect(core.setFailed).not.toHaveBeenCalled();

    const report = summarySpy.mock.calls[0][0] as metrics.JobSummaryReport;
    expect(report.ledgerFreshness?.status).toBe('stale');
    expect(formatJobSummaryMarkdown(report).markdown).toContain(
      '| Ledger freshness | stale (lag: 185.2s, ledger #5123000) |',
    );
  });

  it('failure path (fail-on-stale mode): hard-fails before account checks on stale Horizon and writes Job Summary', async () => {
    (freshness.checkLedgerFreshness as jest.Mock).mockResolvedValue({
      fresh: false,
      reason: 'stale',
      status: 'stale',
      lagSeconds: 240.0,
      latestLedger: 5122900,
      message: 'Horizon appears stale: latest ledger was closed 240.0s ago (threshold: 60s).',
    });

    mockInputs({
      ...baseInputs,
      check_ledger_freshness: 'true',
      max_ledger_lag_seconds: '60',
      ledger_freshness_fail_on_stale: 'true',
    });

    await run();

    expect(horizon.fetchAccount).not.toHaveBeenCalled();
    expect(getOutput('ready')).toBe('false');
    expect(getOutput('reason_code')).toBe('HORIZON_ERROR');
    expect(core.setFailed).toHaveBeenCalledWith(expect.stringContaining('Ledger freshness gate failed'));

    expect(summarySpy).toHaveBeenCalledTimes(1);
    const report = summarySpy.mock.calls[0][0] as metrics.JobSummaryReport;
    expect(report.jobOutcome).toBe('fail');
    expect(report.ledgerFreshness?.status).toBe('stale');
  });

  it('failure path (fail-closed unknown): hard-fails before account checks when Horizon root is unreadable and fail_on_stale is true', async () => {
    (freshness.checkLedgerFreshness as jest.Mock).mockResolvedValue({
      fresh: false,
      reason: 'fetch_failed',
      status: 'unknown',
      lagSeconds: null,
      latestLedger: null,
      message: 'Could not fetch Horizon root for freshness check: HTTP 503. Failing closed.',
    });

    mockInputs({
      ...baseInputs,
      check_ledger_freshness: 'true',
      ledger_freshness_fail_on_stale: 'true',
    });

    await run();

    expect(horizon.fetchAccount).not.toHaveBeenCalled();
    expect(core.setFailed).toHaveBeenCalledWith(expect.stringContaining('Failing closed'));
    const report = summarySpy.mock.calls[0][0] as metrics.JobSummaryReport;
    expect(formatJobSummaryMarkdown(report).markdown).toContain('| Ledger freshness | unknown (lag: _unknown_) |');
  });
});
