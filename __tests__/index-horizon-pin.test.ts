/**
 * Integration tests for Issue #1080 — run() wires horizon_pin_fingerprint
 * into fetchAccount and reports TLS_ERROR on pin mismatch.
 */
import * as core from '@actions/core';
import * as horizon from '../src/horizon';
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
const VALID_PIN =
  'AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99';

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

describe('run() enforces horizon_pin_fingerprint (Issue #1080)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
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

  it('happy path: forwards horizon_pin_fingerprint into fetchAccount options', async () => {
    (horizon.fetchAccount as jest.Mock).mockResolvedValue(FUNDED_ACCOUNT);
    mockInputs({
      ...baseInputs,
      horizon_pin_fingerprint: VALID_PIN,
    });

    await run();

    expect(horizon.fetchAccount).toHaveBeenCalledWith(
      'https://horizon.stellar.org',
      VALID_ADDRESS,
      expect.objectContaining({ pinFingerprint: VALID_PIN }),
    );
    expect(getOutput('ready')).toBe('true');
    expect(core.setFailed).not.toHaveBeenCalled();
  });

  it('failure path: surfaces TLS_ERROR reason_code and fails the run when pin verification mismatches', async () => {
    (horizon.fetchAccount as jest.Mock).mockRejectedValue(
      new horizon.HorizonPinMismatchError(
        'TLS certificate fingerprint mismatch for Horizon endpoint.',
        VALID_PIN,
        '00:11',
      ),
    );
    mockInputs({
      ...baseInputs,
      horizon_pin_fingerprint: VALID_PIN,
    });

    await run();

    expect(getOutput('ready')).toBe('false');
    expect(getOutput('reason_code')).toBe('TLS_ERROR');
    expect(core.error).toHaveBeenCalledWith(expect.stringContaining('fingerprint mismatch'));
    expect(core.setFailed).toHaveBeenCalledWith(expect.stringContaining('Horizon availability'));
  });
});
