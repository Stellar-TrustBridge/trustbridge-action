/**
 * Integration tests for Issue #1081 — verify that outbound non-GitHub HTTP
 * calls (Horizon, TOML/SSRF, webhooks, Soroban RPC, ledger freshness, and
 * dashboard roster) route through `createProxiedFetch()`, honour `NO_PROXY`,
 * preserve SSRF protections, and redact proxy credentials on failures.
 */
import * as fs from 'fs';
import * as path from 'path';
import { Readable } from 'stream';
import fetch from 'node-fetch';
import { fetchAccount } from '../src/horizon';
import { fetchTomlWithCache } from '../src/toml';
import { deliverWebhook, type WebhookPayload } from '../src/webhook';
import { fetchSorobanNetworkPassphrase } from '../src/soroban';
import { fetchHorizonRoot } from '../src/freshness';
import { fetchDashboardRoster } from '../src/roster';

jest.mock('node-fetch', () => ({
  __esModule: true,
  default: jest.fn(),
}));

const mockedNodeFetch = fetch as unknown as jest.Mock;
const VALID_ADDRESS = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

const VALID_WEBHOOK_PAYLOAD: WebhookPayload = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'fixtures', 'webhook-payload.json'), 'utf8'),
);

describe('outbound non-GitHub HTTP proxy routing (Issue #1081)', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.HTTPS_PROXY;
    delete process.env.https_proxy;
    delete process.env.HTTP_PROXY;
    delete process.env.http_proxy;
    delete process.env.NO_PROXY;
    delete process.env.no_proxy;
    mockedNodeFetch.mockReset();
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('routes Horizon fetchAccount through HTTPS_PROXY agent and honours NO_PROXY', async () => {
    process.env.HTTPS_PROXY = 'http://proxy.corp:8080';
    mockedNodeFetch.mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => ({
        id: VALID_ADDRESS,
        account_id: VALID_ADDRESS,
        subentry_count: 0,
        balances: [{ asset_type: 'native', balance: '10.0000000' }],
      }),
    });

    await fetchAccount('https://horizon.stellar.org', VALID_ADDRESS, {
      cacheTtlMs: 0,
      maxRetries: 0,
    });

    expect(mockedNodeFetch).toHaveBeenCalledTimes(1);
    expect(mockedNodeFetch.mock.calls[0][1].agent).toBeDefined();
    expect(mockedNodeFetch.mock.calls[0][1].agent).toHaveProperty('proxy');

    // NO_PROXY bypasses proxy agent on the same Horizon host
    mockedNodeFetch.mockClear();
    process.env.NO_PROXY = 'horizon.stellar.org';

    await fetchAccount('https://horizon.stellar.org', VALID_ADDRESS, {
      cacheTtlMs: 0,
      maxRetries: 0,
    });

    expect(mockedNodeFetch).toHaveBeenCalledTimes(1);
    expect(mockedNodeFetch.mock.calls[0][1].agent).toBeUndefined();
  });

  it('routes stellar.toml (fetchSSRFSafe) through HTTPS_PROXY with Node Readable streaming and enforces size cap', async () => {
    process.env.HTTPS_PROXY = 'http://proxy.corp:8080';
    mockedNodeFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'text/plain' }),
      body: Readable.from([Buffer.from('VERSION="2.0.0"\n')]),
    });

    const okResult = await fetchTomlWithCache('example.org', {
      dnsLookup: async () => ['93.184.216.34'],
      cacheTtlMs: 0,
    });

    expect(okResult.ok).toBe(true);
    expect(mockedNodeFetch).toHaveBeenCalledTimes(1);
    expect(mockedNodeFetch.mock.calls[0][1].agent).toBeDefined();

    // Failure path: oversized Node Readable stream is rejected and destroyed
    mockedNodeFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'text/plain' }),
      body: Readable.from([Buffer.alloc(2048, 'a')]),
    });

    const tooLarge = await fetchTomlWithCache('example.org', {
      dnsLookup: async () => ['93.184.216.34'],
      maxBodyBytes: 64,
      cacheTtlMs: 0,
    });

    expect(tooLarge.ok).toBe(false);
    if (!tooLarge.ok) {
      expect(tooLarge.error).toContain('exceeds limit of 64 bytes');
    }
  });

  it('still blocks SSRF targets before dispatching proxied TOML fetches', async () => {
    process.env.HTTPS_PROXY = 'http://proxy.corp:8080';

    const blocked = await fetchTomlWithCache('127.0.0.1', {
      cacheTtlMs: 0,
    });

    expect(blocked.ok).toBe(false);
    expect(mockedNodeFetch).not.toHaveBeenCalled();
  });

  it('routes dashboard webhooks through HTTPS_PROXY and redacts credentials on transport failure', async () => {
    process.env.HTTPS_PROXY = 'http://proxy.corp:8080';
    mockedNodeFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
    });

    const delivered = await deliverWebhook(VALID_WEBHOOK_PAYLOAD, {
      webhookUrl: 'https://dashboard.example.com/hook',
      webhookSecret: 'test-secret',
      timeoutMs: 5000,
    });

    expect(delivered.sent).toBe(true);
    expect(delivered.statusCode).toBe(200);
    expect(mockedNodeFetch).toHaveBeenCalledTimes(1);
    expect(mockedNodeFetch.mock.calls[0][1].agent).toBeDefined();

    // Failure path: transport error containing proxy credentials is redacted
    mockedNodeFetch.mockRejectedValueOnce(
      new Error('tunnel failed via http://proxyuser:topsecret@proxy.corp:8080'),
    );

    const failed = await deliverWebhook(VALID_WEBHOOK_PAYLOAD, {
      webhookUrl: 'https://dashboard.example.com/hook',
      webhookSecret: 'test-secret',
      timeoutMs: 5000,
    });

    expect(failed.sent).toBe(false);
    expect(failed.error).not.toContain('topsecret');
    expect(failed.error).toContain('http://***@proxy.corp:8080');
  });

  it('routes Soroban RPC, Horizon ledger freshness, and dashboard roster fetches through HTTPS_PROXY', async () => {
    process.env.HTTPS_PROXY = 'http://proxy.corp:8080';

    // 1. Soroban RPC
    mockedNodeFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ result: { passphrase: 'Test SDF Network ; September 2015' } }),
    });
    const passphrase = await fetchSorobanNetworkPassphrase('https://soroban-testnet.stellar.org', 5000);
    expect(passphrase).toBe('Test SDF Network ; September 2015');
    expect(mockedNodeFetch.mock.calls[0][1].agent).toBeDefined();

    // 2. Ledger freshness (Horizon root)
    mockedNodeFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        history_latest_ledger: 50000000,
        history_latest_ledger_closed_at: '2026-01-01T00:00:00Z',
      }),
    });
    const root = await fetchHorizonRoot('https://horizon.stellar.org', { timeoutMs: 5000 });
    expect(root.history_latest_ledger).toBe(50000000);
    expect(mockedNodeFetch.mock.calls[1][1].agent).toBeDefined();

    // 3. Dashboard roster
    mockedNodeFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: new Headers(),
      body: Readable.from([Buffer.from(JSON.stringify({ alice: VALID_ADDRESS }))]),
    });
    const roster = await fetchDashboardRoster('https://roster.example.com/map.json', '', 5000, false);
    expect(roster.alice).toBe(VALID_ADDRESS);
    expect(mockedNodeFetch.mock.calls[2][1].agent).toBeDefined();
  });
});
