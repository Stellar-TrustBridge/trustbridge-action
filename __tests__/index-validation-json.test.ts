/**
 * Integration tests for Issue #1082 — honour write_validation_json and
 * validation_json_path in run(), validate against the published schema,
 * and expose validation_json_path as an action output.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as core from '@actions/core';
import * as horizon from '../src/horizon';
import { validateValidationArtifact } from '../src/outputs';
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

describe('run() honours write_validation_json and validation_json_path (Issue #1082)', () => {
  let workspace: string;
  let originalWorkspace: string | undefined;

  beforeEach(() => {
    jest.clearAllMocks();
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-run-valjson-'));
    originalWorkspace = process.env.GITHUB_WORKSPACE;
    process.env.GITHUB_WORKSPACE = workspace;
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
    github_token: 'ghp_secret_never_written',
    stellar_address_input: VALID_ADDRESS,
    asset_code: 'USDC',
    asset_issuer: USDC_ISSUER,
    horizon_url: 'https://horizon.stellar.org',
    fail_on_missing: 'false',
    posting_mode: 'off',
  };

  it('happy path: writes schema-valid JSON to validation_json_path and exposes the resolved path output', async () => {
    mockInputs({
      ...baseInputs,
      write_validation_json: 'true',
      validation_json_path: 'reports/out/validation.json',
    });

    await run();

    const expectedPath = path.join(workspace, 'reports', 'out', 'validation.json');
    expect(getOutput('validation_json_path')).toBe(expectedPath);
    expect(fs.existsSync(expectedPath)).toBe(true);

    const raw = fs.readFileSync(expectedPath, 'utf8');
    expect(raw).not.toContain('ghp_secret_never_written');
    const parsed = JSON.parse(raw);
    expect(() => validateValidationArtifact(parsed)).not.toThrow();
    expect(parsed.address).toBe(VALID_ADDRESS);
    expect(parsed.readiness.failedLabels).toEqual([]);
    expect(parsed.readiness.ready).toBe(true);
    expect(core.setFailed).not.toHaveBeenCalled();
  });

  it('does not write a file and publishes empty validation_json_path when write_validation_json is false', async () => {
    mockInputs({
      ...baseInputs,
      write_validation_json: 'false',
      validation_json_path: 'validation.json',
    });

    await run();

    expect(getOutput('validation_json_path')).toBe('');
    expect(fs.existsSync(path.join(workspace, 'validation.json'))).toBe(false);
    expect(core.setFailed).not.toHaveBeenCalled();
  });

  it('failure path: rejects path traversal outside workspace, writes nothing, and fails with an actionable message', async () => {
    const escapedPath = path.resolve(workspace, '..', 'escaped-validation.json');
    mockInputs({
      ...baseInputs,
      write_validation_json: 'true',
      validation_json_path: '../escaped-validation.json',
    });

    await run();

    expect(fs.existsSync(escapedPath)).toBe(false);
    expect(getOutput('validation_json_path')).toBe('');
    expect(core.setFailed).toHaveBeenCalledWith(expect.stringContaining('inside the workspace'));
  });

  it('failure path: rejects whitespace-only validation_json_path when write_validation_json is true', async () => {
    mockInputs({
      ...baseInputs,
      write_validation_json: 'true',
      validation_json_path: '   ',
    });

    await run();

    expect(getOutput('validation_json_path')).toBe('');
    expect(core.setFailed).toHaveBeenCalledWith(expect.stringContaining('must not be empty'));
  });
});
