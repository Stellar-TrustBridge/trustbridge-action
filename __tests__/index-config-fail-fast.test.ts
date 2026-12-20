/**
 * Issue #987 — invalid config must fail before any Octokit/Horizon client is
 * constructed or any network request is made.
 *
 * Issue #1105 — extend fail-fast coverage to additional config validation
 * branches in run() (missing required inputs, malformed asset_code, and
 * invalid horizon_url) so the config gate is exercised end-to-end.
 */
import * as core from '@actions/core';
import * as github from '@actions/github';
import fetch from 'node-fetch';
import * as horizon from '../src/horizon';
import { run } from '../src/index';

jest.mock('@actions/core');
jest.mock('@actions/github', () => ({
  context: { eventName: 'workflow_dispatch', payload: {}, repo: { owner: 'o', repo: 'r' } },
  getOctokit: jest.fn(),
}));
jest.mock('node-fetch', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('../src/horizon', () => ({
  ...jest.requireActual('../src/horizon'),
  fetchAccount: jest.fn(),
}));

const VALID_ADDRESS = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const USDC_ISSUER = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';

function setInputs(inputs: Record<string, string>): void {
  (core.getInput as jest.Mock).mockImplementation((name: string) => inputs[name] ?? '');
}

describe('run() fails fast on invalid config (Issue #987)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.GITHUB_TOKEN = 'ghs_test';
  });

  const base = {
    stellar_address: VALID_ADDRESS,
    asset_code: 'USDC',
    asset_issuer: USDC_ISSUER,
    horizon_url: 'https://horizon.stellar.org',
    github_token: 'ghs_test',
  };

  const cases: Array<[string, Record<string, string>]> = [
    ['a malformed stellar_address', { ...base, stellar_address: 'not-an-address' }],
    ['a malformed asset_issuer contract address', { ...base, asset_issuer: 'C' + 'A'.repeat(10) }],
    ['a missing stellar_address', { ...base, stellar_address: '' }],
    ['a missing asset_code', { ...base, asset_code: '' }],
    ['a malformed asset_code', { ...base, asset_code: 'USDC-1' }],
    ['a malformed horizon_url', { ...base, horizon_url: 'not-a-url' }],
  ];

  it.each(cases)('makes zero network calls and builds no Octokit for %s', async (_label, inputs) => {
    setInputs(inputs);

    // run() rejects; the entry point turns that into core.setFailed.
    await expect(run()).rejects.toThrow();

    expect(github.getOctokit).not.toHaveBeenCalled();
    expect(horizon.fetchAccount).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });
});
