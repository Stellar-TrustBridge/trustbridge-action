import {
  getProxyConfig,
  shouldBypassProxy,
  createProxyAgent,
  createProxiedFetch,
  redactProxyUrl,
  redactProxyCredentials,
  safeProxyErrorMessage,
  getOctokitProxyOptions,
} from '../src/proxy';
import { redactString } from '../src/logger';
import { getErrorMessage } from '../src/inputs';
import { HorizonError } from '../src/horizon';

describe('proxy module', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.HTTPS_PROXY;
    delete process.env.https_proxy;
    delete process.env.HTTP_PROXY;
    delete process.env.http_proxy;
    delete process.env.NO_PROXY;
    delete process.env.no_proxy;
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  describe('redactProxyUrl', () => {
    it('redacts userinfo from proxy URL', () => {
      expect(redactProxyUrl('http://user:pass@proxy:8080')).toBe('http://proxy:8080/');
    });

    it('preserves URL without userinfo', () => {
      expect(redactProxyUrl('http://proxy:8080')).toBe('http://proxy:8080');
    });

    it('handles invalid URL gracefully', () => {
      expect(redactProxyUrl('not-a-url')).toBe('not-a-url');
    });

    it('redacts only password when username is present', () => {
      expect(redactProxyUrl('http://user@proxy:8080')).toBe('http://proxy:8080/');
    });
  });

  describe('getProxyConfig', () => {
    it('returns empty config when no proxy env vars set', () => {
      const config = getProxyConfig();
      expect(config.proxyUrl).toBe('');
      expect(config.noProxyHosts).toEqual([]);
    });

    it('reads HTTPS_PROXY', () => {
      process.env.HTTPS_PROXY = 'http://proxy:8080';
      const config = getProxyConfig();
      expect(config.proxyUrl).toBe('http://proxy:8080');
    });

    it('reads https_proxy (lowercase)', () => {
      process.env.https_proxy = 'http://proxy:8080';
      const config = getProxyConfig();
      expect(config.proxyUrl).toBe('http://proxy:8080');
    });

    it('HTTPS_PROXY takes precedence over HTTP_PROXY', () => {
      process.env.HTTPS_PROXY = 'http://secure-proxy:8080';
      process.env.HTTP_PROXY = 'http://plain-proxy:8080';
      const config = getProxyConfig();
      expect(config.proxyUrl).toBe('http://secure-proxy:8080');
    });

    it('falls back to HTTP_PROXY when HTTPS_PROXY not set', () => {
      process.env.HTTP_PROXY = 'http://plain-proxy:8080';
      const config = getProxyConfig();
      expect(config.proxyUrl).toBe('http://plain-proxy:8080');
    });

    it('parses NO_PROXY into array', () => {
      process.env.NO_PROXY = 'localhost,127.0.0.1,.corp.local';
      const config = getProxyConfig();
      expect(config.noProxyHosts).toEqual(['localhost', '127.0.0.1', '.corp.local']);
    });

    it('handles empty NO_PROXY', () => {
      process.env.NO_PROXY = '';
      const config = getProxyConfig();
      expect(config.noProxyHosts).toEqual([]);
    });

    it('trims and lowercases NO_PROXY entries', () => {
      process.env.NO_PROXY = ' LocalHost , CORP.LOCAL ';
      const config = getProxyConfig();
      expect(config.noProxyHosts).toEqual(['localhost', 'corp.local']);
    });
  });

  describe('shouldBypassProxy', () => {
    it('bypasses for exact hostname match', () => {
      expect(shouldBypassProxy('localhost', ['localhost'])).toBe(true);
    });

    it('bypasses for wildcard', () => {
      expect(shouldBypassProxy('anything', ['*'])).toBe(true);
    });

    it('bypasses for domain suffix with leading dot', () => {
      expect(shouldBypassProxy('foo.corp.local', ['.corp.local'])).toBe(true);
    });

    it('bypasses for domain suffix without leading dot', () => {
      expect(shouldBypassProxy('foo.corp.local', ['corp.local'])).toBe(true);
    });

    it('does not bypass for non-matching hostname', () => {
      expect(shouldBypassProxy('external.com', ['localhost', '.corp.local'])).toBe(false);
    });

    it('is case-insensitive', () => {
      expect(shouldBypassProxy('FOO.CORP.LOCAL', ['.corp.local'])).toBe(true);
    });

    it('does not bypass for partial match', () => {
      expect(shouldBypassProxy('notlocalhost', ['localhost'])).toBe(false);
    });

    // ── Issue #451 — NO_PROXY bypass list coverage ────────────────────────────

    it('NO_PROXY wildcard (*) bypasses all hostnames', () => {
      expect(shouldBypassProxy('horizon.stellar.org', ['*'])).toBe(true);
      expect(shouldBypassProxy('api.github.com', ['*'])).toBe(true);
      expect(shouldBypassProxy('anything.example.com', ['*'])).toBe(true);
    });

    it('NO_PROXY exact match for GHES API hostname', () => {
      const noProxy = ['ghes.corp.example.com'];
      expect(shouldBypassProxy('ghes.corp.example.com', noProxy)).toBe(true);
      expect(shouldBypassProxy('other.corp.example.com', noProxy)).toBe(false);
    });

    it('NO_PROXY domain suffix bypasses Horizon on corporate GHES', () => {
      // Enterprise pattern: bypass all *.corp.example.com hosts
      const noProxy = ['.corp.example.com'];
      expect(shouldBypassProxy('horizon.corp.example.com', noProxy)).toBe(true);
      expect(shouldBypassProxy('ghes.corp.example.com', noProxy)).toBe(true);
      expect(shouldBypassProxy('external.evil.com', noProxy)).toBe(false);
    });

    it('NO_PROXY suffix-without-dot bypasses subdomains', () => {
      // corp.example.com without leading dot should still match foo.corp.example.com
      const noProxy = ['corp.example.com'];
      expect(shouldBypassProxy('api.corp.example.com', noProxy)).toBe(true);
    });

    it('NO_PROXY does not bypass root hostname when only subdomain listed', () => {
      // 'sub.corp.local' in NO_PROXY should not bypass 'corp.local' itself
      const noProxy = ['sub.corp.local'];
      expect(shouldBypassProxy('corp.local', noProxy)).toBe(false);
    });

    it('NO_PROXY list with multiple entries — all are evaluated', () => {
      const noProxy = ['localhost', '127.0.0.1', '.corp.local', 'horizon.internal.test'];
      expect(shouldBypassProxy('localhost', noProxy)).toBe(true);
      expect(shouldBypassProxy('127.0.0.1', noProxy)).toBe(true);
      expect(shouldBypassProxy('api.corp.local', noProxy)).toBe(true);
      expect(shouldBypassProxy('horizon.internal.test', noProxy)).toBe(true);
      expect(shouldBypassProxy('horizon.stellar.org', noProxy)).toBe(false);
    });

    // ── Issue #1137 — NO_PROXY ports, IPv6, and wildcard edge cases ───────────

    it('NO_PROXY entry with port matches hostname regardless of port', () => {
      expect(shouldBypassProxy('horizon.internal.test', ['horizon.internal.test:8000'])).toBe(true);
      expect(shouldBypassProxy('horizon.internal.test', ['horizon.internal.test:8000'])).toBe(true);
      expect(shouldBypassProxy('other.internal.test', ['horizon.internal.test:8000'])).toBe(false);
    });

    it('NO_PROXY IPv6 literal bypasses matching IPv6 host', () => {
      expect(shouldBypassProxy('::1', ['::1'])).toBe(true);
      expect(shouldBypassProxy('[::1]', ['::1'])).toBe(true);
      expect(shouldBypassProxy('::1', ['[::1]'])).toBe(true);
      expect(shouldBypassProxy('2001:db8::1', ['::1'])).toBe(false);
    });

    it('NO_PROXY IPv6 entry with port bypasses matching IPv6 host', () => {
      expect(shouldBypassProxy('::1', ['[::1]:8080'])).toBe(true);
      expect(shouldBypassProxy('2001:db8::1', ['[2001:db8::1]:443'])).toBe(true);
    });

    it('NO_PROXY wildcard prefix (*.corp.local) bypasses subdomains', () => {
      expect(shouldBypassProxy('api.corp.local', ['*.corp.local'])).toBe(true);
      expect(shouldBypassProxy('corp.local', ['*.corp.local'])).toBe(false);
    });

    it('NO_PROXY ignores empty entries', () => {
      expect(shouldBypassProxy('horizon.stellar.org', ['', '  ', 'localhost'])).toBe(false);
      expect(shouldBypassProxy('localhost', ['', 'localhost'])).toBe(true);
    });

    it('NO_PROXY with empty list never bypasses', () => {
      expect(shouldBypassProxy('localhost', [])).toBe(false);
    });
  });

  describe('createProxyAgent', () => {
    it('returns undefined when no proxy configured', () => {
      const agent = createProxyAgent('https://horizon.stellar.org');
      expect(agent).toBeUndefined();
    });

    it('returns undefined when hostname is in NO_PROXY', () => {
      process.env.HTTPS_PROXY = 'http://proxy:8080';
      process.env.NO_PROXY = 'horizon.stellar.org';
      const agent = createProxyAgent('https://horizon.stellar.org');
      expect(agent).toBeUndefined();
    });

    it('creates agent when proxy configured and hostname not in NO_PROXY', () => {
      process.env.HTTPS_PROXY = 'http://proxy:8080';
      const agent = createProxyAgent('https://horizon.stellar.org');
      expect(agent).toBeDefined();
    });

    it('returns undefined for invalid target URL', () => {
      process.env.HTTPS_PROXY = 'http://proxy:8080';
      const agent = createProxyAgent('not-a-url');
      expect(agent).toBeUndefined();
    });

    // ── Issue #451 — invalid proxy URL soft-fail ──────────────────────────────

    it('soft-fails (returns undefined) for a completely invalid proxy URL', () => {
      // HttpsProxyAgent constructor will throw for garbage; we must not propagate
      const agent = createProxyAgent('https://horizon.stellar.org', {
        proxyUrl: ':::bad-proxy-url:::',
        noProxyHosts: [],
      });
      expect(agent).toBeUndefined();
    });

    it('soft-fails for a proxy URL with no host', () => {
      const agent = createProxyAgent('https://horizon.stellar.org', {
        proxyUrl: 'http://:8080',
        noProxyHosts: [],
      });
      // Should not throw; may be undefined
      expect(agent).toBeUndefined();
    });

    // ── Issue #1137 — invalid proxy URL variants and fallback ─────────────────

    it('soft-fails for a proxy URL with an unsupported scheme', () => {
      const agent = createProxyAgent('https://horizon.stellar.org', {
        proxyUrl: 'ftp://proxy:21',
        noProxyHosts: [],
      });
      expect(agent).toBeUndefined();
    });

    it('soft-fails for an empty proxy URL string', () => {
      const agent = createProxyAgent('https://horizon.stellar.org', {
        proxyUrl: '',
        noProxyHosts: [],
      });
      expect(agent).toBeUndefined();
    });

    it('falls back to direct connection when no proxy env is configured', () => {
      const agent = createProxyAgent('https://horizon.stellar.org', {
        proxyUrl: '',
        noProxyHosts: [],
      });
      expect(agent).toBeUndefined();
    });

    it('creates agent for IPv6 target host when proxy configured', () => {
      process.env.HTTPS_PROXY = 'http://proxy:8080';
      const agent = createProxyAgent('https://[2001:db8::1]:443');
      expect(agent).toBeDefined();
    });

    it('bypasses proxy for IPv6 target host listed in NO_PROXY', () => {
      process.env.HTTPS_PROXY = 'http://proxy:8080';
      process.env.NO_PROXY = '::1';
      const agent = createProxyAgent('https://[::1]:443');
      expect(agent).toBeUndefined();
    });
  });

  describe('redactProxyCredentials', () => {
    it('redacts credentials embedded in proxy URL', () => {
      const redacted = redactProxyCredentials('http://user:secret@proxy:8080');
      expect(redacted).not.toContain('secret');
      expect(redacted).not.toContain('user');
    });

    it('leaves credential-free proxy URL intact', () => {
      expect(redactProxyCredentials('http://proxy:8080')).toBe('http://proxy:8080');
    });

    it('handles invalid proxy URL without throwing', () => {
      expect(() => redactProxyCredentials('not-a-url')).not.toThrow();
    });
  });

  describe('safeProxyErrorMessage', () => {
    it('redacts credentials from error messages', () => {
      const err = new Error('connect failed via http://user:secret@proxy:8080');
      const msg = safeProxyErrorMessage(err);
      expect(msg).not.toContain('secret');
      expect(msg).not.toContain('user');
    });

    it('handles non-Error values', () => {
      expect(() => safeProxyErrorMessage('raw string')).not.toThrow();
    });

    it('handles HorizonError values', () => {
      const err = new HorizonError('horizon down', 'HORIZON_UNAVAILABLE');
      expect(() => safeProxyErrorMessage(err)).not.toThrow();
    });
  });

  describe('getOctokitProxyOptions', () => {
    it('returns empty options when no proxy configured', () => {
      const opts = getOctokitProxyOptions();
      expect(opts).toEqual({});
    });

    it('returns agent when proxy configured', () => {
      process.env.HTTPS_PROXY = 'http://proxy:8080';
      const opts = getOctokitProxyOptions();
      expect(opts).toBeDefined();
    });

    it('does not leak credentials in returned options', () => {
      process.env.HTTPS_PROXY = 'http://user:secret@proxy:8080';
      const opts = getOctokitProxyOptions();
      expect(JSON.stringify(opts)).not.toContain('secret');
    });
  });

  describe('createProxiedFetch', () => {
    it('returns a fetch function', () => {
      const fetchFn = createProxiedFetch();
      expect(typeof fetchFn).toBe('function');
    });

    it('returns a fetch function when proxy configured', () => {
      process.env.HTTPS_PROXY = 'http://proxy:8080';
      const fetchFn = createProxiedFetch();
      expect(typeof fetchFn).toBe('function');
    });

    it('does not throw when proxy URL is invalid', () => {
      process.env.HTTPS_PROXY = ':::bad-proxy-url:::';
      expect(() => createProxiedFetch()).not.toThrow();
    });
  });

  describe('redaction integration', () => {
    it('redactString masks credentials in proxy URLs', () => {
      const out = redactString('using http://user:secret@proxy:8080');
      expect(out).not.toContain('secret');
    });

    it('getErrorMessage surfaces stable message for errors', () => {
      const msg = getErrorMessage(new Error('boom'));
      expect(typeof msg).toBe('string');
      expect(msg.length).toBeGreaterThan(0);
    });
  });
});
