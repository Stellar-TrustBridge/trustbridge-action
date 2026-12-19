/**
 * Integration tests for Issue #1084 — apply skip_for_maintainers in run()
 * via resolveMaintainerSkipInput + loadCodeowners + isMaintainerActor.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as core from '@actions/core';
import * as github from '@actions/github';
import * as horizon from '../src/horizon';
import { globalMetrics } from '../src/metrics';
import { run } from '../src/index';

jest.mock('@actions/core');
jest.mock('@actions/github', () => ({
  context: {
    eventName: 'issues',
    actor: 'alice',
    payload: { issue: { number: 7 } },
    repo: { owner: 'o', repo: 'r' },
  },
  getOctokit: jest.fn(),
}));
jest.mock('../src/horizon', () => ({
  ...jest.requireActual('../src/horizon'),
  fetchAccount: jest.fn(),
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

describe('run() applies skip_for_maintainers via resolveMaintainerSkipInput and isMaintainerActor (Issue #1084)', () => {
  let workspace: string;
  let originalWorkspace: string | undefined;

  beforeEach(() => {
    jest.clearAllMocks();
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-maint-skip-'));
    originalWorkspace = process.env.GITHUB_WORKSPACE;
    process.env.GITHUB_WORKSPACE = workspace;
    (github.context as { actor: string }).actor = 'alice';
    (horizon.fetchAccount as jest.Mock).mockResolvedValue(FUNDED_ACCOUNT);
  });

  afterEach(() => {
    if (originalWorkspace === undefined) {
      delete process.env.GITHUB_WORKSPACE;
    } else {
      process.env.GITHUB_WORKSPACE = originalWorkspace;
    }
    fs.rmSync(workspace, { recursive: true, force: true });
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

  it('happy path: skips validation with MAINTAINER_SKIPPED when actor is in custom codeowners_path', async () => {
    fs.mkdirSync(path.join(workspace, 'config'), { recursive: true });
    fs.writeFileSync(path.join(workspace, 'config', 'OWNERS'), '* @alice @bob\n', 'utf8');

    mockInputs({
      ...baseInputs,
      skip_for_maintainers: 'true',
      codeowners_path: 'config/OWNERS',
    });

    await run();

    expect(getOutput('ready')).toBe('true');
    expect(getOutput('reason_code')).toBe('MAINTAINER_SKIPPED');
    expect(getOutput('checks_json')).toBe('[]');
    expect(globalMetrics.getJobOutcome().outcome).toBe('skipped');
    expect(horizon.fetchAccount).not.toHaveBeenCalled();
    expect(core.setFailed).not.toHaveBeenCalled();
  });

  it('happy path: skips validation when actor matches maintainers_allowlist', async () => {
    (github.context as { actor: string }).actor = 'carol';
    mockInputs({
      ...baseInputs,
      skip_for_maintainers: 'true',
      maintainers_allowlist: 'dave, @carol',
    });

    await run();

    expect(getOutput('ready')).toBe('true');
    expect(getOutput('reason_code')).toBe('MAINTAINER_SKIPPED');
    expect(globalMetrics.getJobOutcome().outcome).toBe('skipped');
    expect(horizon.fetchAccount).not.toHaveBeenCalled();
  });

  it('honours deprecated skip_if_maintainer when canonical input is unset, and prefers canonical on conflict with warning', async () => {
    mockInputs({
      ...baseInputs,
      skip_if_maintainer: 'true',
      maintainers_allowlist: 'alice',
    });

    await run();
    expect(getOutput('reason_code')).toBe('MAINTAINER_SKIPPED');
    expect(horizon.fetchAccount).not.toHaveBeenCalled();

    jest.clearAllMocks();
    mockInputs({
      ...baseInputs,
      skip_for_maintainers: 'false',
      skip_if_maintainer: 'true',
      maintainers_allowlist: 'alice',
    });

    await run();
    expect(core.warning).toHaveBeenCalledWith(expect.stringContaining('Conflicting inputs skip_for_maintainers'));
    expect(horizon.fetchAccount).toHaveBeenCalledTimes(1);
    expect(getOutput('reason_code')).not.toBe('MAINTAINER_SKIPPED');
  });

  it('failure/non-skip path: runs full validation when actor is not a maintainer', async () => {
    (github.context as { actor: string }).actor = 'external-contributor';
    fs.writeFileSync(path.join(workspace, 'CODEOWNERS'), '* @alice\n', 'utf8');

    mockInputs({
      ...baseInputs,
      skip_for_maintainers: 'true',
      maintainers_allowlist: 'bob',
    });

    await run();

    expect(horizon.fetchAccount).toHaveBeenCalledTimes(1);
    expect(getOutput('reason_code')).toBe('SUCCESS');
    expect(getOutput('ready')).toBe('true');
  });

  it('failure path: rejects path traversal in codeowners_path before reading disk or hitting Horizon', async () => {
    mockInputs({
      ...baseInputs,
      skip_for_maintainers: 'true',
      codeowners_path: '../../etc/passwd',
    });

    await run();

    expect(core.setFailed).toHaveBeenCalledWith(expect.stringContaining('must resolve inside the workspace'));
    expect(horizon.fetchAccount).not.toHaveBeenCalled();
  });
});
