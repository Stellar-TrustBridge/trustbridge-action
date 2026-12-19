/**
 * Integration tests for Issue #1077 — wire federation.ts into run() so
 * name*domain addresses resolve when federation_resolution_enabled is true
 * and emit resolved_stellar_address + memo outputs.
 */
import * as core from '@actions/core';
import * as horizon from '../src/horizon';
import * as federation from '../src/federation';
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
jest.mock('../src/federation', () => ({
  ...jest.requireActual('../src/federation'),
  resolveFederationAddress: jest.fn(),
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

describe('run() resolves federation addresses when federation_resolution_enabled is true (Issue #1077)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (horizon.fetchAccount as jest.Mock).mockResolvedValue(FUNDED_ACCOUNT);
  });

  const baseInputs = {
    github_token: 'ghs_test',
    asset_code: 'USDC',
    asset_issuer: USDC_ISSUER,
    horizon_url: 'https://horizon.stellar.org',
    fail_on_missing: 'false',
    posting_mode: 'off',
  };

  it('happy path: resolves name*domain to G-address, validates on Horizon, and publishes memo outputs', async () => {
    (federation.resolveFederationAddress as jest.Mock).mockResolvedValue({
      gAddress: VALID_ADDRESS,
      memoRequired: true,
      memoType: 'id',
      memo: '987654321',
    });

    mockInputs({
      ...baseInputs,
      stellar_address_input: 'alice*example.com',
      federation_resolution_enabled: 'true',
    });

    await run();

    expect(federation.resolveFederationAddress).toHaveBeenCalledWith('alice*example.com');
    expect(horizon.fetchAccount).toHaveBeenCalledWith(
      'https://horizon.stellar.org',
      VALID_ADDRESS,
      expect.any(Object),
    );
    expect(getOutput('ready')).toBe('true');
    expect(getOutput('resolved_stellar_address')).toBe(VALID_ADDRESS);
    expect(getOutput('federation_memo_required')).toBe('true');
    expect(getOutput('federation_memo_type')).toBe('id');
    expect(getOutput('federation_memo')).toBe('987654321');
    expect(core.setFailed).not.toHaveBeenCalled();
  });

  it('skips federation resolver for plain G-addresses even when federation_resolution_enabled is true', async () => {
    mockInputs({
      ...baseInputs,
      stellar_address_input: VALID_ADDRESS,
      federation_resolution_enabled: 'true',
    });

    await run();

    expect(federation.resolveFederationAddress).not.toHaveBeenCalled();
    expect(horizon.fetchAccount).toHaveBeenCalledTimes(1);
    expect(getOutput('resolved_stellar_address')).toBe('');
    expect(getOutput('federation_memo_required')).toBe('false');
    expect(getOutput('federation_memo_type')).toBe('');
    expect(getOutput('federation_memo')).toBe('');
  });

  it('failure path: keeps federation default-off and rejects name*domain without network calls when disabled', async () => {
    mockInputs({
      ...baseInputs,
      stellar_address_input: 'alice*example.com',
      federation_resolution_enabled: 'false',
    });

    await expect(run()).rejects.toThrow('federation_resolution_enabled is false');
    expect(federation.resolveFederationAddress).not.toHaveBeenCalled();
    expect(horizon.fetchAccount).not.toHaveBeenCalled();
  });

  it('failure path: rejects with an actionable error when federation resolution returns null', async () => {
    (federation.resolveFederationAddress as jest.Mock).mockResolvedValue(null);

    mockInputs({
      ...baseInputs,
      stellar_address_input: 'unknown*example.com',
      federation_resolution_enabled: 'true',
    });

    await expect(run()).rejects.toThrow('Failed to resolve Stellar federation address');
    expect(federation.resolveFederationAddress).toHaveBeenCalledWith('unknown*example.com');
    expect(horizon.fetchAccount).not.toHaveBeenCalled();
  });
});
