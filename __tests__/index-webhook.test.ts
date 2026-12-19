/**
 * Integration tests for Issue #1075 — wire webhook.ts into run() so
 * webhook_url notifications are delivered, posting_mode: dry-run skips
 * delivery, secrets are masked, and OIDC mode fails closed.
 */
import * as core from '@actions/core';
import * as horizon from '../src/horizon';
import * as webhook from '../src/webhook';
import { run } from '../src/index';

jest.mock('@actions/core');
jest.mock('@actions/github', () => ({
  context: {
    eventName: 'issues',
    payload: { issue: { number: 99 } },
    repo: { owner: 'stellar-org', repo: 'payout-repo' },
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

describe('run() wires webhook.ts notifications (Issue #1075)', () => {
  let sendSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    (horizon.fetchAccount as jest.Mock).mockResolvedValue(FUNDED_ACCOUNT);
    sendSpy = jest.spyOn(webhook, 'sendWebhookNotification').mockResolvedValue(undefined);
  });

  afterEach(() => {
    sendSpy.mockRestore();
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

  it('happy path: calls sendWebhookNotification with HMAC config, rotation secret, and masks both secrets', async () => {
    mockInputs({
      ...baseInputs,
      webhook_url: 'https://dashboard.example.com/api/webhooks/trustbridge',
      webhook_secret: 'whsec_current_secret_123',
      webhook_secret_previous: 'whsec_previous_secret_456',
      webhook_timeout_ms: '7500',
      webhook_auth_mode: 'hmac',
    });

    await run();

    expect(core.setSecret).toHaveBeenCalledWith('whsec_current_secret_123');
    expect(core.setSecret).toHaveBeenCalledWith('whsec_previous_secret_456');
    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(sendSpy).toHaveBeenCalledWith(
      expect.objectContaining({ valid: true }),
      VALID_ADDRESS,
      expect.objectContaining({
        webhookUrl: 'https://dashboard.example.com/api/webhooks/trustbridge',
        webhookSecret: 'whsec_current_secret_123',
        webhookSecretPrevious: 'whsec_previous_secret_456',
        timeoutMs: 7500,
        authMode: 'hmac',
        oidcAudience: 'trustbridge-dashboard',
      }),
      'stellar-org/payout-repo',
      99,
      undefined,
      false,
    );
    expect(core.setFailed).not.toHaveBeenCalled();
  });

  it('honours posting_mode: dry-run by skipping webhook delivery', async () => {
    mockInputs({
      ...baseInputs,
      posting_mode: 'dry-run',
      webhook_url: 'https://dashboard.example.com/api/webhooks/trustbridge',
      webhook_secret: 'whsec_dry_run_secret',
    });

    await run();

    expect(sendSpy).not.toHaveBeenCalled();
    expect(core.info).toHaveBeenCalledWith(expect.stringContaining('skipping webhook delivery'));
  });

  it('skips webhook delivery when webhook_url is empty', async () => {
    mockInputs({
      ...baseInputs,
      webhook_url: '',
    });

    await run();

    expect(sendSpy).not.toHaveBeenCalled();
  });

  it('failure path: rejects invalid webhook_auth_mode before any Horizon call', async () => {
    mockInputs({
      ...baseInputs,
      webhook_url: 'https://dashboard.example.com/api/webhooks/trustbridge',
      webhook_auth_mode: 'basic',
    });

    await expect(run()).rejects.toThrow('Invalid webhook_auth_mode "basic"');
    expect(horizon.fetchAccount).not.toHaveBeenCalled();
    expect(sendSpy).not.toHaveBeenCalled();
  });

  it('failure path: OIDC mode fails closed via core.setFailed when ID token cannot be minted', async () => {
    sendSpy.mockRestore();
    (core.getIDToken as jest.Mock).mockRejectedValue(
      new Error('Unable to get ACTIONS_ID_TOKEN_REQUEST_URL env variable'),
    );
    const deliverSpy = jest.spyOn(webhook, 'deliverWebhook');

    mockInputs({
      ...baseInputs,
      webhook_url: 'https://dashboard.example.com/api/webhooks/trustbridge',
      webhook_auth_mode: 'oidc',
      webhook_oidc_audience: 'custom-aud',
    });

    await run();

    expect(core.setFailed).toHaveBeenCalledWith(expect.stringContaining('OIDC token minting failed'));
    expect(core.setFailed).toHaveBeenCalledWith(expect.stringContaining('custom-aud'));
    expect(deliverSpy).not.toHaveBeenCalled();
    deliverSpy.mockRestore();
  });
});
