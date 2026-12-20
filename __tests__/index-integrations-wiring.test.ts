/**
 * run()-level wiring of the webhook (#1075), dashboard roster (#1076) and
 * federation (#1077) modules.
 */
import * as core from '@actions/core';
import * as github from '@actions/github';
import * as horizon from '../src/horizon';
import { run } from '../src/index';
import { fetchSSRFSafe } from '../src/ssrf';
import { computeWebhookSignature, validateWebhookPayload } from '../src/webhook';

jest.mock('@actions/core');
jest.mock('@actions/github', () => ({
  context: { eventName: 'issues', payload: {}, repo: { owner: 'o', repo: 'r' } },
  getOctokit: jest.fn(),
}));
jest.mock('../src/horizon', () => ({
  ...jest.requireActual('../src/horizon'),
  fetchAccount: jest.fn(),
}));
jest.mock('../src/ssrf', () => ({
  ...jest.requireActual('../src/ssrf'),
  fetchSSRFSafe: jest.fn(),
  defaultSSRFDnsLookup: jest.fn().mockResolvedValue(['93.184.216.34']),
}));

const ADDRESS = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const ISSUER = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
const HOOK = 'https://hooks.example.com/tb';
const ROSTER = 'https://dashboard.example.com/roster';

const fetchMock = jest.fn();
const fetchAccount = horizon.fetchAccount as jest.Mock;
const fetchToml = fetchSSRFSafe as jest.Mock;
const realFetch = global.fetch;

function setInputs(inputs: Record<string, string>): void {
  const all: Record<string, string> = { github_token: 't', posting_mode: 'off', ...inputs };
  (core.getInput as jest.Mock).mockImplementation((name: string) => all[name] ?? '');
}
const output = (name: string): unknown =>
  (core.setOutput as jest.Mock).mock.calls.filter(([n]) => n === name).pop()?.[1];
const validated = (): unknown => fetchAccount.mock.calls[0]?.[1];

beforeEach(() => {
  jest.resetAllMocks();
  global.fetch = fetchMock as unknown as typeof fetch;
  (jest.requireMock('../src/ssrf') as { defaultSSRFDnsLookup: jest.Mock }).defaultSSRFDnsLookup.mockResolvedValue([
    '93.184.216.34',
  ]);
  github.context.payload = { issue: { number: 7 }, assignee: { login: 'Alice' } };
  fetchAccount.mockResolvedValue({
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
  });
});
afterAll(() => {
  global.fetch = realFetch;
});

describe('webhook (#1075)', () => {
  const base = { stellar_address_input: ADDRESS, webhook_url: HOOK };

  it('delivers one signed, schema-valid, redacted payload', async () => {
    fetchMock.mockResolvedValue({ status: 200 });
    setInputs({ ...base, webhook_secret: 's3' });
    await run();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(HOOK);
    expect(init.headers['X-TrustBridge-Signature']).toBe(computeWebhookSignature(init.body, 's3'));
    const payload = JSON.parse(init.body);
    expect(validateWebhookPayload(payload)).toEqual([]);
    expect(payload).toMatchObject({ repository: 'o/r', issue_number: 7, result: { valid: true } });
    expect(payload.assets).toHaveLength(1);
    expect(init.body).not.toContain(ADDRESS);
    expect(core.setSecret).toHaveBeenCalledWith('s3');
  });

  it.each([{ webhook_url: '' }, { posting_mode: 'dry-run' }])('sends nothing with %j', async (extra) => {
    setInputs({ ...base, ...extra });
    await run();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fails closed when the OIDC token cannot be minted', async () => {
    (core.getIDToken as jest.Mock).mockRejectedValue(new Error('no token'));
    setInputs({ ...base, webhook_auth_mode: 'oidc', webhook_secret: 's3' });
    await run();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(core.setFailed).toHaveBeenCalledWith(expect.stringContaining('OIDC token minting failed'));
  });

  it('warns without failing on a network error', async () => {
    fetchMock.mockRejectedValue(new Error('boom'));
    setInputs(base);
    await run();
    expect(core.warning).toHaveBeenCalledWith(expect.stringMatching(/Webhook .*non-fatal/));
    expect(core.setFailed).not.toHaveBeenCalled();
  });

  it.each([
    [{ webhook_url: 'http://hooks.example.com' }, /webhook_url must be/],
    [{ webhook_url: 'https://127.0.0.1/x' }, /webhook_url must be/],
    [{ webhook_auth_mode: 'odic' }, /webhook_auth_mode must be/],
  ])('rejects %j before any network call', async (extra, message) => {
    setInputs({ ...base, ...extra });
    await expect(run()).rejects.toThrow(message);
    expect(fetchAccount).not.toHaveBeenCalled();
  });
});

describe('dashboard roster (#1076)', () => {
  const respond = (body: unknown, status = 200) =>
    fetchMock.mockImplementation(async () => new Response(JSON.stringify(body), { status }));

  it('wins over the map and direct input and reports a masked conflict', async () => {
    respond({ alice: ADDRESS });
    setInputs({
      dashboard_roster_url: ROSTER,
      dashboard_roster_secret: 'rs',
      assignee_address_map: JSON.stringify({ alice: ISSUER }),
      stellar_address_input: ISSUER,
    });
    await run();

    expect(validated()).toBe(ADDRESS);
    expect(fetchMock.mock.calls[0][1].headers['X-TrustBridge-Signature']).toMatch(/^sha256=/);
    expect(output('has_conflicts')).toBe('true');
    const report = JSON.parse(String(output('conflict_report')));
    expect(report.conflicts[0].sources.map((s: { source: string }) => s.source)).toEqual([
      'dashboard_roster',
      'assignee_map',
      'workflow_input',
    ]);
    expect(String(output('conflict_report'))).not.toContain(ISSUER);
  });

  it('falls back to the map for an assignee missing from the roster', async () => {
    respond({ bob: ISSUER });
    setInputs({ dashboard_roster_url: ROSTER, assignee_address_map: JSON.stringify({ alice: ADDRESS }) });
    await run();
    expect(validated()).toBe(ADDRESS);
    expect(output('has_conflicts')).toBe('false');
  });

  it('warns when falling back to direct input', async () => {
    respond({});
    setInputs({ dashboard_roster_url: ROSTER, stellar_address_input: ADDRESS });
    await run();
    expect(validated()).toBe(ADDRESS);
    expect(core.warning).toHaveBeenCalledWith(expect.stringContaining('not found in the configured roster'));
  });

  it('fails when the assignee has no address anywhere', async () => {
    respond({});
    setInputs({ dashboard_roster_url: ROSTER });
    await expect(run()).rejects.toThrow(/Assignee "Alice" is not present/);
  });

  it('fails closed when the roster cannot be fetched', async () => {
    respond({}, 503);
    setInputs({ dashboard_roster_url: ROSTER, stellar_address_input: ADDRESS });
    await expect(run()).rejects.toThrow(/HTTP 503/);
    expect(fetchAccount).not.toHaveBeenCalled();
  });
});

describe('federation (#1077)', () => {
  const base = { stellar_address_input: 'alice*example.com', federation_resolution_enabled: 'true' };
  const body = (text: string) => ({ ok: true, text: async () => text });

  it('resolves a standard FEDERATION_SERVER and publishes address and memo', async () => {
    fetchToml
      .mockResolvedValueOnce(body('FEDERATION_SERVER="https://fed.example.com/federation"\n'))
      .mockResolvedValueOnce(body(JSON.stringify({ account_id: ADDRESS, memo_type: 'id', memo: '42' })));
    setInputs(base);
    await run();

    expect(new URL(fetchToml.mock.calls[1][0]).searchParams.get('q')).toBe('alice*example.com');
    expect(validated()).toBe(ADDRESS);
    expect(output('federation_resolved_address')).toBe(ADDRESS);
    expect(output('federation_memo_type')).toBe('id');
    expect(output('federation_memo')).toBe('42');
  });

  it('is off by default and makes no request', async () => {
    setInputs({ ...base, federation_resolution_enabled: '' });
    await expect(run()).rejects.toThrow(/federation_resolution_enabled is false/);
    expect(fetchToml).not.toHaveBeenCalled();
  });

  it('fails before Horizon when the lookup fails', async () => {
    fetchToml.mockResolvedValue({ ok: false, error: 'Request timed out' });
    setInputs(base);
    await expect(run()).rejects.toThrow(/could not be resolved/);
    expect(fetchAccount).not.toHaveBeenCalled();
  });

  it('leaves the outputs empty for a plain G-address', async () => {
    setInputs({ ...base, stellar_address_input: ADDRESS });
    await run();
    expect(fetchToml).not.toHaveBeenCalled();
    expect(output('federation_resolved_address')).toBe('');
  });
});
