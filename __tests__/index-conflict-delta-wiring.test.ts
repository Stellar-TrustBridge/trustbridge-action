/**
 * run()-level regression tests for the address conflict report (#1087), the
 * previous_validation_path delta (#1088) and the account_not_found network
 * mismatch probe (#1089), plus claimable_balance_policy wiring (#1086).
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as core from '@actions/core';
import * as github from '@actions/github';
import * as horizon from '../src/horizon';
import * as comment from '../src/comment';
import * as metrics from '../src/metrics';
import { run } from '../src/index';

jest.mock('@actions/core');
jest.mock('@actions/github', () => ({
  context: { eventName: 'issues', payload: {}, repo: { owner: 'o', repo: 'r' } },
  getOctokit: jest.fn(),
}));
jest.mock('../src/horizon', () => ({
  ...jest.requireActual('../src/horizon'),
  fetchAccount: jest.fn(),
  fetchClaimableBalanceCount: jest.fn(),
}));
jest.mock('../src/comment', () => ({
  ...jest.requireActual('../src/comment'),
  formatCommentBody: jest.fn(),
}));

const ADDRESS = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const OTHER = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
const ISSUER = OTHER;

const fetchAccount = horizon.fetchAccount as jest.Mock;
const fetchClaimable = horizon.fetchClaimableBalanceCount as jest.Mock;
const formatCommentBody = comment.formatCommentBody as jest.Mock;
let writeJobSummary: jest.SpyInstance;
const fetchMock = jest.fn();
const realFetch = global.fetch;

function setInputs(inputs: Record<string, string>): void {
  const all: Record<string, string> = { github_token: 't', posting_mode: 'off', ...inputs };
  (core.getInput as jest.Mock).mockImplementation((name: string) => all[name] ?? '');
}
const commentSections = (): string =>
  (formatCommentBody.mock.calls[formatCommentBody.mock.calls.length - 1]?.[1]?.extraSections ?? []).join('\n');
const summarySections = (): string =>
  (writeJobSummary.mock.calls.map(([r]) => r).filter((r) => r.extraSections).pop()?.extraSections ?? []).join('\n');
const commentResult = () => formatCommentBody.mock.calls[formatCommentBody.mock.calls.length - 1]?.[0];

const funded = {
  id: ADDRESS,
  account_id: ADDRESS,
  sequence: '1',
  subentry_count: 1,
  num_sponsoring: 0,
  num_sponsored: 0,
  balances: [
    { balance: '10.0000000', asset_type: 'native' },
    { balance: '1.0000000', asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: ISSUER },
  ],
};

let tmpDir: string;
beforeEach(() => {
  jest.resetAllMocks();
  const actual = jest.requireActual('../src/comment') as typeof comment;
  formatCommentBody.mockImplementation(actual.formatCommentBody);
  global.fetch = fetchMock as unknown as typeof fetch;
  github.context.payload = { issue: { number: 7 }, assignee: { login: 'Alice' } };
  fetchAccount.mockResolvedValue(funded);
  fetchClaimable.mockResolvedValue(0);
  writeJobSummary = jest.spyOn(metrics, 'writeJobSummary').mockResolvedValue(undefined);
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-delta-'));
});
afterEach(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
afterAll(() => {
  global.fetch = realFetch;
});

describe('address conflict report (#1087)', () => {
  it('renders a masked conflict table in the comment and Job Summary when sources disagree', async () => {
    setInputs({ assignee_address_map: JSON.stringify({ alice: ADDRESS }), stellar_address_input: OTHER });
    await run();
    expect(fetchAccount.mock.calls[0][1]).toBe(ADDRESS);
    const md = commentSections();
    expect(md).toContain('Input source conflicts detected');
    expect(md).toContain('assignee_map');
    expect(md).toContain('workflow_input');
    expect(md).not.toContain(OTHER);
    expect(summarySections()).toContain('Input source conflicts detected');
  });

  it('renders nothing when sources agree', async () => {
    setInputs({ assignee_address_map: JSON.stringify({ alice: ADDRESS }), stellar_address_input: ADDRESS });
    await run();
    expect(commentSections()).not.toContain('conflicts');
  });

  it('renders nothing with a single source', async () => {
    setInputs({ stellar_address_input: ADDRESS });
    await run();
    expect(commentSections()).toBe('');
    expect(summarySections()).toBe('');
  });
});

describe('previous_validation_path delta (#1088)', () => {
  const writePrevious = (checks: Array<{ label: string; passed: boolean }>): string => {
    const file = path.join(tmpDir, 'validation.json');
    fs.writeFileSync(file, JSON.stringify({ schemaVersion: '1.0.0', timestamp: '2026-12-14T03:00:00.000Z', checks }));
    return file;
  };

  it('shows newly passed checks against the previous artifact in comment and Job Summary', async () => {
    const file = writePrevious([
      { label: 'Account funded', passed: false },
      { label: 'USDC trustline', passed: false },
    ]);
    setInputs({ stellar_address_input: ADDRESS, previous_validation_path: file });
    await run();
    const md = commentSections();
    expect(md).toContain('### Delta vs previous run');
    expect(md).toContain('2026-12-14T03:00:00.000Z');
    expect(md).toMatch(/Newly passed:.*Account funded/);
    expect(summarySections()).toContain('### Delta vs previous run');
  });

  it('skips the section (no failure) when the file is missing', async () => {
    setInputs({ stellar_address_input: ADDRESS, previous_validation_path: path.join(tmpDir, 'nope.json') });
    await run();
    expect(commentSections()).toBe('');
    expect(core.setFailed).not.toHaveBeenCalled();
    expect(core.info).toHaveBeenCalledWith(expect.stringContaining('skipping the delta section'));
  });

  it('skips the section when the file is malformed JSON', async () => {
    const file = path.join(tmpDir, 'validation.json');
    fs.writeFileSync(file, '{not json');
    setInputs({ stellar_address_input: ADDRESS, previous_validation_path: file });
    await run();
    expect(commentSections()).toBe('');
    expect(core.setFailed).not.toHaveBeenCalled();
  });
});

describe('network mismatch on account_not_found (#1089)', () => {
  beforeEach(() => {
    fetchAccount.mockRejectedValue(new horizon.HorizonError('Not Found', 404, false));
  });

  it('mainnet configured, active on testnet: one probe and the mismatch hint', async () => {
    fetchMock.mockResolvedValue({ status: 200 });
    setInputs({ stellar_address_input: ADDRESS, horizon_url: 'https://horizon.stellar.org' });
    await run();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(`https://horizon-testnet.stellar.org/accounts/${ADDRESS}`);
    expect(commentResult().remediation.split('\n')[0]).toMatch(/network/i);
    expect(core.warning).toHaveBeenCalledWith(expect.stringContaining('active on testnet'));
  });

  it('testnet configured, active on mainnet: probes mainnet', async () => {
    fetchMock.mockResolvedValue({ status: 200 });
    setInputs({ stellar_address_input: ADDRESS, horizon_url: 'https://horizon-testnet.stellar.org' });
    await run();
    expect(fetchMock.mock.calls[0][0]).toBe(`https://horizon.stellar.org/accounts/${ADDRESS}`);
    expect(core.warning).toHaveBeenCalledWith(expect.stringContaining('active on public'));
  });

  it('probe failure falls back to the generic remediation', async () => {
    fetchMock.mockRejectedValue(new Error('ECONNRESET'));
    setInputs({ stellar_address_input: ADDRESS, horizon_url: 'https://horizon.stellar.org' });
    await run();
    expect(commentResult().remediation.split('\n')[0]).toContain('Activate');
  });
});

describe('claimable_balance_policy (#1086)', () => {
  it('count: one claimant request, surfaced on a funded account', async () => {
    fetchClaimable.mockResolvedValue(2);
    setInputs({ stellar_address_input: ADDRESS, claimable_balance_policy: 'count' });
    await run();
    expect(fetchClaimable).toHaveBeenCalledTimes(1);
    expect(fetchClaimable.mock.calls[0][1]).toBe(ADDRESS);
    expect(commentResult().checks).toContainEqual(expect.objectContaining({ label: 'Claimable balances', passed: true }));
  });

  it('ignore (default): no claimant request', async () => {
    setInputs({ stellar_address_input: ADDRESS });
    await run();
    expect(fetchClaimable).not.toHaveBeenCalled();
  });

  it('rejects an unknown policy before any Horizon call', async () => {
    setInputs({ stellar_address_input: ADDRESS, claimable_balance_policy: 'sum' });
    await expect(run()).rejects.toThrow(/claimable_balance_policy/);
    expect(fetchAccount).not.toHaveBeenCalled();
  });
});
