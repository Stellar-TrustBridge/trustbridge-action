import { spawnSync } from 'child_process';
import * as http from 'http';
import * as path from 'path';

const SCRIPT = path.resolve(__dirname, '..', 'scripts', 'horizon-check.js');

interface StubServer {
  url: string;
  close: () => Promise<void>;
}

function startStub(handler: http.RequestListener): Promise<StubServer> {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

function runScript(env: Record<string, string>) {
  return spawnSync(process.execPath, [SCRIPT], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
    timeout: 15000,
  });
}

describe('scripts/horizon-check.js', () => {
  it('reports healthy Horizon and exits 0', async () => {
    const stub = await startStub((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          network_passphrase: 'Test SDF Network ; September 2015',
          history_latest_ledger: 12345,
        }),
      );
    });
    try {
      const result = runScript({
        HORIZON_URL: stub.url,
        NETWORK_PASSPHRASE: 'Test SDF Network ; September 2015',
      });
      expect(result.status).toBe(0);
      expect(result.stdout).toMatch(/healthy|ok|pass/i);
    } finally {
      await stub.close();
    }
  });

  it('fails on a 5xx response', async () => {
    const stub = await startStub((_req, res) => {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'service unavailable' }));
    });
    try {
      const result = runScript({
        HORIZON_URL: stub.url,
        NETWORK_PASSPHRASE: 'Test SDF Network ; September 2015',
      });
      expect(result.status).not.toBe(0);
      expect(`${result.stdout}${result.stderr}`).toMatch(/503|5\d\d|unavailable|fail/i);
    } finally {
      await stub.close();
    }
  });

  it('fails on a timeout', async () => {
    const stub = await startStub((_req, _res) => {
      // Never respond; let the script time out.
    });
    try {
      const result = runScript({
        HORIZON_URL: stub.url,
        NETWORK_PASSPHRASE: 'Test SDF Network ; September 2015',
        HORIZON_TIMEOUT_MS: '500',
      });
      expect(result.status).not.toBe(0);
      expect(`${result.stdout}${result.stderr}`).toMatch(/timeout|timed out|abort/i);
    } finally {
      await stub.close();
    }
  });

  it('fails on a non-JSON body', async () => {
    const stub = await startStub((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('not json at all');
    });
    try {
      const result = runScript({
        HORIZON_URL: stub.url,
        NETWORK_PASSPHRASE: 'Test SDF Network ; September 2015',
      });
      expect(result.status).not.toBe(0);
      expect(`${result.stdout}${result.stderr}`).toMatch(/json|parse|invalid/i);
    } finally {
      await stub.close();
    }
  });

  it('fails on a wrong network passphrase', async () => {
    const stub = await startStub((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          network_passphrase: 'Public Global Stellar Network ; September 2015',
          history_latest_ledger: 12345,
        }),
      );
    });
    try {
      const result = runScript({
        HORIZON_URL: stub.url,
        NETWORK_PASSPHRASE: 'Test SDF Network ; September 2015',
      });
      expect(result.status).not.toBe(0);
      expect(`${result.stdout}${result.stderr}`).toMatch(/passphrase|network/i);
    } finally {
      await stub.close();
    }
  });
});
