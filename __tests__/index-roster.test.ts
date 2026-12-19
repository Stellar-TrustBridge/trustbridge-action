/**
 * Integration tests for Issue #1076 — wire roster.ts into run() so
 * dashboard_roster_url is fetched, merged with assignee_address_map per
 * documented precedence, masks dashboard_roster_secret, and reports conflicts.
 */
import * as core from '@actions/core';
import * as horizon from '../src/horizon';
import * as roster from '../src/roster';
import { run } from '../src/index';

jest.mock('@actions/core');
jest.mock('@actions/github', () => ({
  context: {
    eventName: 'issues',
    actor: 'octocat',
    payload: { assignee: { login: 'alice' }, issue: { number: 12 } },
    repo: { owner: 'o', repo: 'r' },
  },
  getOctokit: jest.fn(),
}));
jest.mock('../src/horizon', () => ({
  ...jest.requireActual('../src/horizon'),
  fetchAccount: jest.fn(),
}));

const ADDR_DASHBOARD = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const ADDR_LOCAL = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
const ADDR_WORKFLOW = 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ';
const USDC_ISSUER = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';

function fundedAccount(address: string) {
  return {
    id: address,
    account_id: address,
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
}

function mockInputs(inputs: Record<string, string>): void {
  (core.getInput as jest.Mock).mockImplementation((name: string) => inputs[name] ?? '');
}

function getOutput(name: string): string | undefined {
  const calls = (core.setOutput as jest.Mock).mock.calls as Array<[string, string]>;
  const match = [...calls].reverse().find(([k]) => k === name);
  return match?.[1];
}

describe('run() wires dashboard_roster_url and conflict reporting (Issue #1076)', () => {
  let fetchRosterSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    fetchRosterSpy = jest.spyOn(roster, 'fetchDashboardRoster');
    (horizon.fetchAccount as jest.Mock).mockImplementation(async (_h: string, addr: string) =>
      fundedAccount(addr),
    );
  });

  afterEach(() => {
    fetchRosterSpy.mockRestore();
  });

  const baseInputs = {
    github_token: 'ghs_test',
    asset_code: 'USDC',
    asset_issuer: USDC_ISSUER,
    horizon_url: 'https://horizon.stellar.org',
    fail_on_missing: 'true',
    posting_mode: 'off',
  };

  it('happy path: resolves assignee address from dashboard_roster_url and masks dashboard_roster_secret', async () => {
    fetchRosterSpy.mockResolvedValue({ alice: ADDR_DASHBOARD });

    mockInputs({
      ...baseInputs,
      dashboard_roster_url: 'https://dashboard.example.com/api/roster',
      dashboard_roster_secret: 'roster_hmac_secret_999',
      dashboard_roster_timeout_ms: '4000',
      dashboard_roster_allow_http: 'false',
    });

    await run();

    expect(core.setSecret).toHaveBeenCalledWith('roster_hmac_secret_999');
    expect(fetchRosterSpy).toHaveBeenCalledWith(
      'https://dashboard.example.com/api/roster',
      'roster_hmac_secret_999',
      4000,
      false,
    );
    expect(horizon.fetchAccount).toHaveBeenCalledWith(
      'https://horizon.stellar.org',
      ADDR_DASHBOARD,
      expect.any(Object),
    );
    expect(getOutput('ready')).toBe('true');
    expect(getOutput('has_conflicts')).toBe('false');
    expect(core.setFailed).not.toHaveBeenCalled();
  });

  it('prefers dashboard_roster_url over assignee_address_map and surfaces disagreement in conflict_report', async () => {
    fetchRosterSpy.mockResolvedValue({ alice: ADDR_DASHBOARD });

    mockInputs({
      ...baseInputs,
      dashboard_roster_url: 'https://dashboard.example.com/api/roster',
      assignee_address_map: JSON.stringify({ alice: ADDR_LOCAL }),
    });

    await run();

    expect(horizon.fetchAccount).toHaveBeenCalledWith(
      'https://horizon.stellar.org',
      ADDR_DASHBOARD,
      expect.any(Object),
    );
    expect(getOutput('has_conflicts')).toBe('true');
    const report = JSON.parse(getOutput('conflict_report') ?? '{}') as {
      hasConflicts: boolean;
      conflicts: Array<{ field: string; resolvedValue: string; sources: Array<{ source: string; value: string }> }>;
    };
    expect(report.hasConflicts).toBe(true);
    expect(report.conflicts[0].field).toBe('stellar_address');
    expect(report.conflicts[0].resolvedValue).toBe(ADDR_DASHBOARD);
    expect(report.conflicts[0].sources.map((s) => s.source)).toEqual(['dashboard_roster', 'assignee_map']);
  });

  it('prefers explicit stellar_address_input over dashboard_roster_url and records the conflict', async () => {
    fetchRosterSpy.mockResolvedValue({ alice: ADDR_DASHBOARD });

    mockInputs({
      ...baseInputs,
      stellar_address_input: ADDR_WORKFLOW,
      dashboard_roster_url: 'https://dashboard.example.com/api/roster',
    });

    await run();

    expect(horizon.fetchAccount).toHaveBeenCalledWith(
      'https://horizon.stellar.org',
      ADDR_WORKFLOW,
      expect.any(Object),
    );
    expect(getOutput('has_conflicts')).toBe('true');
    const report = JSON.parse(getOutput('conflict_report') ?? '{}') as {
      conflicts: Array<{ resolvedValue: string; sources: Array<{ source: string }> }>;
    };
    expect(report.conflicts[0].resolvedValue).toBe(ADDR_WORKFLOW);
    expect(report.conflicts[0].sources.map((s) => s.source)).toEqual(['workflow_input', 'dashboard_roster']);
  });

  it('failure path: blocks SSRF-unsafe dashboard_roster_url before any Horizon call', async () => {
    fetchRosterSpy.mockRestore();
    mockInputs({
      ...baseInputs,
      dashboard_roster_url: 'http://127.0.0.1:8080/roster',
      dashboard_roster_allow_http: 'false',
    });

    await expect(run()).rejects.toThrow(/failed security validation/i);
    expect(horizon.fetchAccount).not.toHaveBeenCalled();
  });

  it('failure path: propagates dashboard roster HTTP failure cleanly without calling Horizon', async () => {
    fetchRosterSpy.mockRejectedValue(new Error('Dashboard roster returned HTTP 503'));

    mockInputs({
      ...baseInputs,
      dashboard_roster_url: 'https://dashboard.example.com/api/roster',
    });

    await expect(run()).rejects.toThrow('Dashboard roster returned HTTP 503');
    expect(horizon.fetchAccount).not.toHaveBeenCalled();
  });
});
