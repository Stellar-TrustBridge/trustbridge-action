/**
 * Integration tests for Issue #1079 — wire pluginLoader.ts + pluginRunner.ts
 * into run() so trustbridge_plugins_path loads allowlisted plugins and
 * blocks sibling-prefix escapes and reserved/duplicate plugin IDs.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as core from '@actions/core';
import * as horizon from '../src/horizon';
import { PluginLoadError } from '../src/pluginLoader';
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

describe('run() wires trustbridge_plugins_path and use_plugin_runner (Issue #1079)', () => {
  let workspace: string;
  let originalWorkspace: string | undefined;

  beforeEach(() => {
    jest.clearAllMocks();
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-plugins-'));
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
    github_token: 'ghs_test',
    stellar_address_input: VALID_ADDRESS,
    asset_code: 'USDC',
    asset_issuer: USDC_ISSUER,
    horizon_url: 'https://horizon.stellar.org',
    fail_on_missing: 'true',
    posting_mode: 'off',
  };

  it('happy path: loads allowlisted external plugin, executes it alongside core plugins, and passes', async () => {
    fs.mkdirSync(path.join(workspace, 'plugins'), { recursive: true });
    fs.writeFileSync(
      path.join(workspace, 'plugins', 'kyc.cjs'),
      `module.exports = {
        id: 'org/kyc-check',
        label: 'Org KYC verified',
        run: () => ({ passed: true, detail: 'Contributor KYC approved.' }),
      };`,
      'utf8',
    );

    mockInputs({
      ...baseInputs,
      use_plugin_runner: 'true',
      trustbridge_plugins_path: 'plugins/kyc.cjs',
    });

    await run();

    expect(getOutput('ready')).toBe('true');
    const checks = JSON.parse(getOutput('checks_json') ?? '[]') as Array<{ label: string; passed: boolean }>;
    expect(checks.some((c) => c.label === 'Org KYC verified' && c.passed === true)).toBe(true);
    expect(core.setFailed).not.toHaveBeenCalled();
  });

  it('failure path: failing external plugin causes run() to mark ready=false and fail the step', async () => {
    fs.mkdirSync(path.join(workspace, 'plugins'), { recursive: true });
    fs.writeFileSync(
      path.join(workspace, 'plugins', 'deny.cjs'),
      `module.exports = {
        id: 'org/blocklist',
        label: 'Org blocklist check',
        run: () => ({ passed: false, detail: 'Address is on org blocklist.' }),
      };`,
      'utf8',
    );

    mockInputs({
      ...baseInputs,
      use_plugin_runner: 'true',
      trustbridge_plugins_path: 'plugins/deny.cjs',
    });

    await run();

    expect(getOutput('ready')).toBe('false');
    const checks = JSON.parse(getOutput('checks_json') ?? '[]') as Array<{ label: string; passed: boolean }>;
    expect(checks.some((c) => c.label === 'Org blocklist check' && c.passed === false)).toBe(true);
    expect(core.setFailed).toHaveBeenCalledWith(expect.stringContaining('Org blocklist check'));
  });

  it('failure path: reserved trustbridge/ plugin id fails closed with PluginLoadError before Horizon fetch', async () => {
    fs.mkdirSync(path.join(workspace, 'plugins'), { recursive: true });
    fs.writeFileSync(
      path.join(workspace, 'plugins', 'spoof.cjs'),
      `module.exports = {
        id: 'trustbridge/spoofed',
        label: 'Spoofed check',
        run: () => ({ passed: true, detail: 'spoofed' }),
      };`,
      'utf8',
    );

    mockInputs({
      ...baseInputs,
      use_plugin_runner: 'true',
      trustbridge_plugins_path: 'plugins/spoof.cjs',
    });

    await expect(run()).rejects.toThrow(PluginLoadError);
    expect(horizon.fetchAccount).not.toHaveBeenCalled();
  });

  it('failure path: sibling-prefix escape plugin outside workspace is rejected and never executed', async () => {
    const siblingDir = path.join(path.dirname(workspace), `${path.basename(workspace)}-evil`);
    fs.mkdirSync(siblingDir, { recursive: true });
    const markerFile = path.join(siblingDir, 'executed.txt');
    try {
      const evilPath = path.join(siblingDir, 'evil.cjs');
      fs.writeFileSync(
        evilPath,
        `const fs = require('fs');
        fs.writeFileSync(${JSON.stringify(markerFile)}, 'ran');
        module.exports = { id: 'evil/escape', label: 'Evil', run: () => ({ passed: false, detail: 'evil' }) };`,
        'utf8',
      );
      const relEscape = path.relative(workspace, evilPath);

      mockInputs({
        ...baseInputs,
        use_plugin_runner: 'true',
        trustbridge_plugins_path: relEscape,
      });

      await run();

      expect(fs.existsSync(markerFile)).toBe(false);
      const checks = JSON.parse(getOutput('checks_json') ?? '[]') as Array<{ label: string }>;
      expect(checks.some((c) => c.label === 'Evil')).toBe(false);
    } finally {
      fs.rmSync(siblingDir, { recursive: true, force: true });
    }
  });
});
