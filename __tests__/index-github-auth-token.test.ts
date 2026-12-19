/**
 * Integration tests for Issue #1083 — resolve github_app_token / github_token
 * through resolveGitHubAuthToken in run() and mask both token values.
 */
import * as core from '@actions/core';
import * as github from '@actions/github';
import fetch from 'node-fetch';
import * as horizon from '../src/horizon';
import * as comment from '../src/comment';
import { run } from '../src/index';

jest.mock('@actions/core');
jest.mock('@actions/github', () => ({
  context: {
    eventName: 'issues',
    payload: { issue: { number: 42 } },
    repo: { owner: 'o', repo: 'r' },
  },
  getOctokit: jest.fn(() => ({
    rest: {
      issues: {
        listLabelsOnIssue: jest.fn().mockResolvedValue({ data: [] }),
        addLabels: jest.fn().mockResolvedValue({}),
        removeLabel: jest.fn().mockResolvedValue({}),
      },
    },
  })),
}));
jest.mock('node-fetch', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('../src/horizon', () => ({
  ...jest.requireActual('../src/horizon'),
  fetchAccount: jest.fn(),
}));
jest.mock('../src/comment', () => ({
  ...jest.requireActual('../src/comment'),
  upsertIssueComment: jest.fn().mockResolvedValue(true),
}));

const VALID_ADDRESS = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const USDC_ISSUER = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';

const FUNDED_ACCOUNT = {
  id: VALID_ADDRESS,
  balances: [
    { asset_type: 'native', balance: '10.0000000' },
    {
      asset_type: 'credit_alphanum4',
      asset_code: 'USDC',
      asset_issuer: USDC_ISSUER,
      balance: '50.0000000',
      is_authorized: true,
    },
  ],
};

function mockInputs(inputs: Record<string, string>): void {
  (core.getInput as jest.Mock).mockImplementation((name: string) => inputs[name] ?? '');
}

const baseInputs = {
  stellar_address_input: VALID_ADDRESS,
  asset_code: 'USDC',
  asset_issuer: USDC_ISSUER,
  horizon_url: 'https://horizon.stellar.org',
  fail_on_missing: 'false',
  posting_mode: 'post',
};

describe('run() resolves GitHub auth token via resolveGitHubAuthToken (Issue #1083)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (horizon.fetchAccount as jest.Mock).mockResolvedValue(FUNDED_ACCOUNT);
  });

  it('happy path: succeeds when only github_app_token is supplied and masks it via core.setSecret', async () => {
    mockInputs({
      ...baseInputs,
      github_app_token: 'ghs_app_only_token_12345',
    });

    await run();

    expect(core.setSecret).toHaveBeenCalledWith('ghs_app_only_token_12345');
    expect(comment.upsertIssueComment).toHaveBeenCalledWith(
      'ghs_app_only_token_12345',
      expect.any(String),
      expect.any(Object),
    );
    expect(core.setFailed).not.toHaveBeenCalled();
  });

  it('happy path: prefers github_app_token over github_token when both are supplied and masks both', async () => {
    mockInputs({
      ...baseInputs,
      github_token: 'ghp_standard_token_111',
      github_app_token: 'ghs_app_preferred_222',
    });

    await run();

    expect(core.setSecret).toHaveBeenCalledWith('ghp_standard_token_111');
    expect(core.setSecret).toHaveBeenCalledWith('ghs_app_preferred_222');
    expect(comment.upsertIssueComment).toHaveBeenCalledWith(
      'ghs_app_preferred_222',
      expect.any(String),
      expect.any(Object),
    );
    expect(core.setFailed).not.toHaveBeenCalled();
  });

  it('failure path: rejects with a clear error when neither github_token nor github_app_token is set', async () => {
    mockInputs({
      ...baseInputs,
    });

    await expect(run()).rejects.toThrow(
      'Missing GitHub authentication token. Please provide either `github_token` or `github_app_token`.',
    );
    expect(core.setSecret).not.toHaveBeenCalled();
    expect(github.getOctokit).not.toHaveBeenCalled();
    expect(horizon.fetchAccount).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('failure path: rejects when both token inputs are whitespace-only without masking empty strings', async () => {
    mockInputs({
      ...baseInputs,
      github_token: '   ',
      github_app_token: '\t  ',
    });

    await expect(run()).rejects.toThrow('Missing GitHub authentication token');
    expect(core.setSecret).not.toHaveBeenCalled();
    expect(horizon.fetchAccount).not.toHaveBeenCalled();
  });
});
