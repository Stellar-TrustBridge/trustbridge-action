/** run() wiring for the freshness guard, external plugins and the pin (#1078, #1079, #1080). */
import * as core from '@actions/core';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import fetch from 'node-fetch';
import * as horizon from '../src/horizon';
import { run } from '../src/index';
import { makeHorizonAccount } from './helpers/horizon-account';

const mockSummary: string[] = [];
jest.mock('@actions/core', () => ({
  ...jest.createMockFromModule<object>('@actions/core'),
  summary: {
    addRaw(text: string) { mockSummary.push(text); return this; },
    write: async () => undefined,
  },
}));
jest.mock('@actions/github', () => ({
  context: { eventName: 'workflow_dispatch', payload: {}, repo: { owner: 'o', repo: 'r' } },
  getOctokit: jest.fn(),
}));
jest.mock('node-fetch', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('../src/horizon', () => ({
  ...jest.requireActual('../src/horizon'),
  fetchAccount: jest.fn(),
}));

const ADDRESS = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const ISSUER = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
const fetchAccount = horizon.fetchAccount as jest.Mock;
const fetchMock = fetch as unknown as jest.Mock;

function fundedAccount() {
  const account = makeHorizonAccount({ nativeBalance: '42.0000000' });
  account.balances = [
    { asset_type: 'native', balance: '42.0000000', buying_liabilities: '0', selling_liabilities: '0' },
    {
      asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: ISSUER, balance: '1.0000000',
      limit: '1000.0000000', buying_liabilities: '0', selling_liabilities: '0',
    },
  ];
  return account;
}

function serveRoot(lagSeconds: number): void {
  fetchMock.mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({
      history_latest_ledger: 123,
      history_latest_ledger_closed_at: new Date(Date.now() - lagSeconds * 1000).toISOString(),
    }),
  });
}

async function runWith(inputs: Record<string, string>) {
  const all: Record<string, string> = {
    stellar_address_input: ADDRESS, github_token: 't', posting_mode: 'off', asset_issuer: ISSUER, ...inputs,
  };
  (core.getInput as jest.Mock).mockImplementation((name: string) => all[name] ?? '');
  await run();
  const outputs = Object.fromEntries((core.setOutput as jest.Mock).mock.calls);
  const warnings = (core.warning as jest.Mock).mock.calls.map(([m]) => String(m)).join('\n');
  const failures = (core.setFailed as jest.Mock).mock.calls.map(([m]) => String(m)).join('\n');
  return { outputs, warnings, failures, summary: mockSummary.join('') };
}

// Each run() adds signal handlers to the process.
process.setMaxListeners(50);

const originalEnv = process.env;
let workspace: string;

beforeEach(() => {
  jest.clearAllMocks();
  mockSummary.length = 0;
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'trustbridge-wiring-'));
  process.env = { ...originalEnv, GITHUB_WORKSPACE: workspace, GITHUB_STEP_SUMMARY: path.join(workspace, 's.md') };
  for (const name of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy']) delete process.env[name];
  fetchAccount.mockResolvedValue(fundedAccount());
});

afterEach(() => {
  process.env = originalEnv;
  fs.rmSync(workspace, { recursive: true, force: true });
});

describe('check_ledger_freshness (#1078)', () => {
  const enabled = { check_ledger_freshness: 'true' };

  it('does not probe Horizon when disabled', async () => {
    const { outputs, summary } = await runWith({});
    expect(outputs.ready).toBe('true');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(summary).not.toContain('Ledger freshness');
  });

  it('probes once and passes on a fresh node', async () => {
    serveRoot(3);
    const { outputs, summary } = await runWith(enabled);
    expect(outputs.ready).toBe('true');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(summary).toMatch(/\| Ledger freshness \| ok \(lag \d+\.\d s\) \|/);
  });

  it('warns but continues on a stale node by default', async () => {
    serveRoot(600);
    const { outputs, warnings, summary } = await runWith(enabled);
    expect(outputs.ready).toBe('true');
    expect(warnings).toContain('Horizon appears stale');
    expect(summary).toContain('| Ledger freshness | stale (lag 600');
  });

  it('honours max_ledger_lag_seconds', async () => {
    serveRoot(600);
    const { warnings } = await runWith({ ...enabled, max_ledger_lag_seconds: '900' });
    expect(warnings).not.toContain('stale');
  });

  it('blocks a stale node before any account request, batch included', async () => {
    serveRoot(600);
    const { outputs, failures, summary } = await runWith({
      ...enabled, ledger_freshness_fail_on_stale: 'true', stellar_addresses: ADDRESS,
    });
    expect(outputs.ready).toBe('false');
    expect(outputs.reason_code).toBe('HORIZON_ERROR');
    expect(failures).toContain('Batch validation skipped');
    expect(fetchAccount).not.toHaveBeenCalled();
    expect(summary).toContain('run blocked');
  });

  it('fails closed when the probe fails and fail_on_stale is set', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 503 });
    const { outputs, summary } = await runWith({ ...enabled, ledger_freshness_fail_on_stale: 'true' });
    expect(outputs.ready).toBe('false');
    expect(fetchAccount).not.toHaveBeenCalled();
    expect(summary).toContain('| Ledger freshness | unknown, run blocked |');
  });
});

describe('trustbridge_plugins_path (#1079)', () => {
  function plugin(name: string, body: string, id = 'acme/kyc'): string {
    fs.writeFileSync(
      path.join(workspace, name),
      `module.exports = { id: '${id}', label: 'KYC', run(ctx) { ${body} } };`,
    );
    return name;
  }

  it('adds a passing plugin check', async () => {
    const { outputs } = await runWith({
      use_plugin_runner: 'true',
      trustbridge_plugins_path: plugin('ok.cjs', "return { passed: ctx.account !== null, detail: 'kyc ok' };"),
    });
    expect(outputs.ready).toBe('true');
    expect(outputs.checks_json).toContain('kyc ok');
  });

  it.each([
    ['fails', "return { passed: false, detail: 'kyc missing' };", 'kyc missing'],
    ['throws', "throw new Error('kyc boom');", 'kyc boom'],
    ['is async', "return Promise.resolve({ passed: true, detail: 'x' });", 'synchronously'],
  ])('blocks readiness when the plugin %s', async (_name, body, expected) => {
    const { outputs, failures } = await runWith({
      use_plugin_runner: 'true',
      trustbridge_plugins_path: plugin('bad.cjs', body),
    });
    expect(outputs.ready).toBe('false');
    expect(outputs.reason_code).toBe('FAILED');
    expect(outputs.checks_json).toContain(expected);
    expect(failures).toContain('KYC');
  });

  it('cannot turn an unfunded account into a pass', async () => {
    fetchAccount.mockRejectedValue(new horizon.HorizonError('not found', 404));
    const { outputs } = await runWith({
      use_plugin_runner: 'true',
      trustbridge_plugins_path: plugin('ok.cjs', "return { passed: true, detail: String(ctx.account) };"),
    });
    expect(outputs.ready).toBe('false');
    expect(outputs.reason_code).toBe('ACCOUNT_NOT_FUNDED');
  });

  it('warns and loads nothing without use_plugin_runner', async () => {
    const { outputs, warnings } = await runWith({
      trustbridge_plugins_path: plugin('bad.cjs', "return { passed: false, detail: 'nope' };"),
    });
    expect(outputs.ready).toBe('true');
    expect(warnings).toContain('use_plugin_runner is not true');
  });

  it('fails before any Horizon request when a plugin claims a reserved id', async () => {
    await expect(
      runWith({
        use_plugin_runner: 'true',
        trustbridge_plugins_path: plugin('evil.cjs', 'return {};', 'trustbridge/trustline'),
      }),
    ).rejects.toMatchObject({ reason: 'reserved_id' });
    expect(fetchAccount).not.toHaveBeenCalled();
  });
});

describe('horizon_pin_fingerprint (#1080)', () => {
  const pin = Array(32).fill('AB').join(':');

  it('rejects a malformed pin before any request', async () => {
    await expect(runWith({ horizon_pin_fingerprint: 'AA:BB' })).rejects.toThrow(/horizon_pin_fingerprint/);
    expect(fetchAccount).not.toHaveBeenCalled();
  });

  it('passes the pin to Horizon requests and reports TLS_ERROR on mismatch', async () => {
    fetchAccount.mockRejectedValue(new horizon.HorizonPinMismatchError('fingerprint mismatch', pin, ''));
    const { outputs, failures } = await runWith({ horizon_pin_fingerprint: pin, stellar_addresses: ADDRESS });
    expect(fetchAccount).toHaveBeenCalledTimes(1);
    expect(fetchAccount.mock.calls[0][2]).toMatchObject({ pinFingerprint: pin });
    expect(outputs.ready).toBe('false');
    expect(outputs.reason_code).toBe('TLS_ERROR');
    expect(failures).toContain('Batch validation skipped');
  });
});
