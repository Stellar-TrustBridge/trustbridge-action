/**
 * Pinning and proxying of real Horizon requests (#1080, #1081).
 *
 * Runs a local HTTPS server and CONNECT proxy. `*.test` hostnames resolve to
 * loopback, so the SSRF guard sees ordinary hostnames and needs no mocking.
 */
let mockCa: string | undefined;
let mockAgentOptions: { rejectUnauthorized?: boolean } | undefined;
jest.mock('https', () => {
  const actual = jest.requireActual('https');
  class Agent extends actual.Agent {
    constructor(opts: object) {
      super({ ...opts, ca: mockCa });
      mockAgentOptions = opts;
    }
  }
  return { ...actual, Agent };
});
jest.mock('tls', () => {
  const actual = jest.requireActual('tls');
  return { ...actual, connect: (o: object, cb?: () => void) => actual.connect({ ...o, ca: mockCa }, cb) };
});

import * as childProcess from 'child_process';
import { X509Certificate } from 'crypto';
import type * as Dns from 'dns';
import * as fs from 'fs';
import * as http from 'http';
import * as https from 'https';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { fetchAccount, fetchHomeDomainIssuerAccount, HorizonPinMismatchError, parsePinFingerprint } from '../src/horizon';
import { checkLedgerFreshness } from '../src/freshness';
import { fetchSSRFSafe } from '../src/ssrf';
import { fetchSorobanNetworkPassphrase } from '../src/soroban';
import { resolveOutboundFetch } from '../src/proxy';
import { makeHorizonAccount } from './helpers/horizon-account';

// The mutable builtin that `net` and `tls` read `lookup` from.
const realDns = jest.requireActual<typeof Dns>('dns');

const ADDRESS = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const WRONG_PIN = Array(32).fill('AB').join(':');
const PROXY_VARS = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'NO_PROXY', 'no_proxy'];

describe('Horizon transport', () => {
  const originalEnv = process.env;
  let tmpDir: string;
  let server: https.Server;
  let proxy: http.Server;
  let pin: string;
  let base: string;
  let fallback: string;
  let proxyUrl: string;
  let requests: string[];
  let tunnels: string[];
  const sockets = new Set<net.Socket>();
  let status: number;
  const options = { maxRetries: 0, cacheTtlMs: 0, timeoutMs: 5000 };

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'horizon-transport-'));
    const key = path.join(tmpDir, 'key.pem');
    const cert = path.join(tmpDir, 'cert.pem');
    childProcess.execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-keyout', key, '-out', cert,
      '-subj', '/CN=horizon.test',
      '-addext', 'subjectAltName=DNS:horizon.test,DNS:fallback.test,DNS:toml.test',
    ], { stdio: 'ignore' });
    mockCa = fs.readFileSync(cert, 'utf8');
    https.globalAgent.options.ca = mockCa; // unpinned direct requests
    pin = new X509Certificate(mockCa).fingerprint256;

    server = https.createServer({ key: fs.readFileSync(key), cert: mockCa }, (req, res) => {
      requests.push(`${req.headers.host?.split(':')[0]}${req.url}`);
      if (req.url === '/.well-known/stellar.toml') {
        res.end('VERSION="2.0.0"\n');
        return;
      }
      res.statusCode = req.headers.host?.startsWith('horizon.test') ? status : 200;
      if (res.statusCode === 302) res.setHeader('location', `https://fallback.test:${port(server)}/`);
      res.setHeader('content-type', 'application/json');
      if (req.method === 'POST') {
        res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { passphrase: 'Test Net' } }));
      } else if (req.url === '/') {
        res.end(JSON.stringify({ history_latest_ledger: 7, history_latest_ledger_closed_at: new Date().toISOString() }));
      } else {
        res.end(JSON.stringify(makeHorizonAccount({ nativeBalance: '42.0000000' })));
      }
    });
    proxy = http.createServer();
    proxy.on('connect', (req, client) => {
      tunnels.push(String(req.url).split(':')[0]);
      const upstream = net.connect(port(server), '127.0.0.1', () => {
        client.write('HTTP/1.1 200 OK\r\n\r\n');
        upstream.pipe(client).pipe(upstream);
      });
      upstream.on('error', () => client.destroy());
      client.on('error', () => upstream.destroy());
    });
    for (const s of [server, proxy]) s.on('connection', (socket: net.Socket) => sockets.add(socket));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', r));
    base = `https://horizon.test:${port(server)}`;
    fallback = `https://fallback.test:${port(server)}`;
    proxyUrl = `http://proxy.test:${port(proxy)}`;
  });

  function port(s: net.Server): number {
    return (s.address() as net.AddressInfo).port;
  }

  afterAll(async () => {
    delete https.globalAgent.options.ca;
    for (const socket of sockets) socket.destroy();
    await Promise.all([server, proxy].map((s) => new Promise((r) => s.close(r))));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    requests = [];
    tunnels = [];
    status = 200;
    process.env = { ...originalEnv };
    for (const name of PROXY_VARS) delete process.env[name];
    jest.spyOn(realDns, 'lookup').mockImplementation(((host: string, opts: unknown, cb: unknown) => {
      const done = (typeof opts === 'function' ? opts : cb) as (...args: unknown[]) => void;
      if (!host.endsWith('.test')) return done(new Error(`unexpected lookup: ${host}`));
      return (opts as { all?: boolean })?.all
        ? done(null, [{ address: '127.0.0.1', family: 4 }])
        : done(null, '127.0.0.1', 4);
    }) as unknown as typeof Dns.lookup);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    process.env = originalEnv;
  });

  describe('certificate pinning (#1080)', () => {
    it('serves the account when the pin matches', async () => {
      const account = await fetchAccount(base, ADDRESS, { ...options, pinFingerprint: pin });
      expect(account.balances[0].balance).toBe('42.0000000');
    });

    it('fails on mismatch without sending a request, retrying or failing over', async () => {
      await expect(
        fetchAccount(base, ADDRESS, {
          ...options, maxRetries: 3, retryBaseDelayMs: 0, pinFingerprint: WRONG_PIN, fallbackUrls: [fallback],
        }),
      ).rejects.toThrow(HorizonPinMismatchError);
      expect(requests).toEqual([]);
    });

    it('pins the fallback endpoint too', async () => {
      status = 503;
      const ok = await fetchAccount(base, ADDRESS, { ...options, pinFingerprint: pin, fallbackUrls: [fallback] });
      expect(ok._servedByUrl).toBe(fallback);

      // Primary is unreachable, so only the fallback presents a certificate.
      requests = [];
      await expect(
        fetchAccount('https://dead.test:1', ADDRESS, {
          ...options, pinFingerprint: WRONG_PIN, fallbackUrls: [fallback],
        }),
      ).rejects.toThrow(HorizonPinMismatchError);
      expect(requests).toEqual([]);
    });

    it('refuses plain HTTP and redirects while a pin is set', async () => {
      await expect(
        fetchAccount('http://horizon.test', ADDRESS, { ...options, pinFingerprint: pin }),
      ).rejects.toThrow(/not HTTPS/);

      status = 302;
      await expect(fetchAccount(base, ADDRESS, { ...options, pinFingerprint: pin })).rejects.toThrow(/redirect/);
      expect(requests).toHaveLength(1);
    });

    it('always rejects an untrusted chain, which would otherwise skip the pin check', async () => {
      const trusted = mockCa;
      mockCa = undefined;
      try {
        await expect(
          fetchAccount(base, ADDRESS, { ...options, pinFingerprint: WRONG_PIN }),
        ).rejects.toThrow(/TLS\/certificate verification failed/);
        // Explicit, so NODE_TLS_REJECT_UNAUTHORIZED=0 cannot turn it off.
        expect(mockAgentOptions?.rejectUnauthorized).toBe(true);
        expect(requests).toEqual([]);
      } finally {
        mockCa = trusted;
      }
    });

    it('does not swallow a mismatch on the home-domain issuer lookup', async () => {
      await expect(
        fetchHomeDomainIssuerAccount(base, ADDRESS, { ...options, pinFingerprint: WRONG_PIN }),
      ).rejects.toThrow(HorizonPinMismatchError);
    });

    it('validates the fingerprint format', () => {
      expect(parsePinFingerprint('  ')).toBe('');
      expect(parsePinFingerprint(` ${pin} `)).toBe(pin);
      expect(() => parsePinFingerprint('AA:BB')).toThrow(/horizon_pin_fingerprint/);
    });
  });

  describe('HTTPS_PROXY routing (#1081)', () => {
    it('tunnels Horizon, freshness, stellar.toml, Soroban and webhook-style requests', async () => {
      process.env.HTTPS_PROXY = proxyUrl;

      await fetchAccount(base, ADDRESS, options);
      expect((await checkLedgerFreshness(base)).status).toBe('ok');
      const toml = await fetchSSRFSafe(`https://toml.test:${port(server)}/.well-known/stellar.toml`);
      expect(toml.ok && (await toml.text())).toBe('VERSION="2.0.0"\n');
      expect(await fetchSorobanNetworkPassphrase(`${base}/rpc`, 5000)).toBe('Test Net');
      expect((await resolveOutboundFetch()(`${base}/hook`, { method: 'POST', body: '{}' })).status).toBe(200);

      expect(tunnels).toEqual(['horizon.test', 'horizon.test', 'toml.test', 'horizon.test', 'horizon.test']);
    });

    it('enforces the body cap on proxied stellar.toml responses', async () => {
      process.env.HTTPS_PROXY = proxyUrl;
      const result = await fetchSSRFSafe(`https://toml.test:${port(server)}/.well-known/stellar.toml`, { maxBodyBytes: 4 });
      expect(result).toMatchObject({ ok: false, error: expect.stringContaining('4 bytes') });
    });

    it('connects directly for NO_PROXY hosts', async () => {
      process.env.HTTPS_PROXY = proxyUrl;
      process.env.NO_PROXY = 'horizon.test';
      await fetchAccount(base, ADDRESS, options);
      expect(requests).toHaveLength(1);
      expect(tunnels).toEqual([]);
    });

    it('reports an unreachable proxy instead of going direct', async () => {
      process.env.HTTPS_PROXY = 'http://proxy.test:1';
      await expect(fetchAccount(base, ADDRESS, options)).rejects.toThrow(/ECONNREFUSED/);
      expect(requests).toEqual([]);
    });

    it('enforces the pin through the proxy', async () => {
      process.env.HTTPS_PROXY = proxyUrl;
      await fetchAccount(base, ADDRESS, { ...options, pinFingerprint: pin });
      await expect(
        fetchAccount(base, ADDRESS, { ...options, pinFingerprint: WRONG_PIN }),
      ).rejects.toThrow(HorizonPinMismatchError);
      expect(tunnels).toHaveLength(2);
      expect(requests).toHaveLength(1);
    });
  });
});
