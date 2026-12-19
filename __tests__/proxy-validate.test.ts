/**
 * Tests for Issue #1033 — validateProxyUrl return-contract tests for
 * every rejection branch in proxy.ts
 *
 * validateProxyUrl returns null for an accepted proxy URL or an error
 * string describing why it was rejected. This file covers every branch.
 */

import { validateProxyUrl } from '../src/proxy';

describe('validateProxyUrl — accepted schemes', () => {
  it.each([
    ['http://proxy.corp:8080'],
    ['https://proxy.corp:8080'],
    ['http://proxy.corp:8080/'],
    ['https://secure.proxy.example.com:3128'],
  ])('accepts %s and returns null', (url) => {
    expect(validateProxyUrl(url)).toBeNull();
  });
});

describe('validateProxyUrl — empty / blank / non-string inputs', () => {
  it('rejects empty string', () => {
    expect(validateProxyUrl('')).toBe('Proxy URL is empty');
  });

  it('rejects whitespace-only string', () => {
    expect(validateProxyUrl('   ')).toBe('Proxy URL is empty');
  });
});

describe('validateProxyUrl — malformed URLs', () => {
  it('rejects a completely malformed URL', () => {
    expect(validateProxyUrl('not-a-url')).toBe('Proxy URL is malformed');
  });

  it('rejects URL with no recognizable scheme (treated as unsupported scheme)', () => {
    // `proxy.corp:8080` — the URL constructor interprets `proxy.corp` as the
    // scheme, which is not http(s), so the unsupported-scheme branch fires.
    const result = validateProxyUrl('proxy.corp:8080');
    expect(result).not.toBeNull();
    expect(result).toContain('unsupported scheme');
  });
});

describe('validateProxyUrl — rejected schemes', () => {
  it.each([
    ['file:///etc/passwd', 'file:'],
    ['ftp://proxy.corp:21', 'ftp:'],
    ['gopher://proxy.corp:70', 'gopher:'],
    ['socks5://proxy.corp:1080', 'socks5:'],
    ['data:text/plain,hello', 'data:'],
  ])('rejects %s with unsupported-scheme message', (url, scheme) => {
    const result = validateProxyUrl(url);
    expect(result).toContain('unsupported scheme');
    expect(result).toContain(scheme);
  });
});

describe('validateProxyUrl — embedded credentials', () => {
  it('rejects user:pass@host', () => {
    expect(validateProxyUrl('http://user:pass@proxy.corp:8080')).toBe(
      'Proxy URL must not contain embedded credentials',
    );
  });

  it('rejects username-only @ form', () => {
    expect(validateProxyUrl('http://admin@proxy.corp:8080')).toBe(
      'Proxy URL must not contain embedded credentials',
    );
  });

  it('rejects password-only form (empty username)', () => {
    // URL like http://:secret@host — URL.password is 'secret'
    expect(validateProxyUrl('http://:secret@proxy.corp:8080')).toBe(
      'Proxy URL must not contain embedded credentials',
    );
  });

  it('error message never echoes the credential value', () => {
    const result = validateProxyUrl('http://alice:s3cr3t@proxy.corp:8080');
    expect(result).not.toBeNull();
    expect(result).not.toContain('s3cr3t');
    expect(result).not.toContain('alice');
  });
});

describe('validateProxyUrl — missing host', () => {
  it('rejects URL with empty host', () => {
    // http:// with nothing after the scheme gives an empty hostname
    const result = validateProxyUrl('http://:8080');
    // Either "missing a hostname" or "malformed" is acceptable
    expect(result).not.toBeNull();
  });
});

describe('validateProxyUrl — non-numeric / invalid ports', () => {
  it('accepts a URL with a valid numeric port', () => {
    expect(validateProxyUrl('http://proxy.corp:3128')).toBeNull();
  });

  it('rejects a URL whose port makes it unparseable', () => {
    // Browsers/Node reject ports like 99999 — the URL constructor throws
    expect(validateProxyUrl('http://proxy.corp:99999')).toBe('Proxy URL is malformed');
  });
});

describe('validateProxyUrl — SSRF-blocked IP literals', () => {
  it.each([
    ['http://127.0.0.1:8080', 'loopback'],
    ['http://10.0.0.1:8080', 'private range 10.x'],
    ['http://192.168.1.1:3128', 'private range 192.168.x'],
    ['http://172.16.0.1:3128', 'private range 172.16.x'],
    ['http://169.254.169.254:80', 'link-local / metadata'],
  ])('rejects %s (%s)', (url) => {
    const result = validateProxyUrl(url);
    expect(result).not.toBeNull();
    expect(result).toContain('blocked by SSRF policy');
  });
});

describe('validateProxyUrl — hostname canonicalization', () => {
  it('accepts uppercase hostname (URL constructor lowercases it automatically)', () => {
    // The URL constructor normalises hostnames to lowercase, so PROXY.CORP
    // becomes proxy.corp in parsed.hostname and passes the lowercase check.
    expect(validateProxyUrl('http://PROXY.CORP:8080')).toBeNull();
  });

  it('rejects trailing dot on hostname', () => {
    expect(validateProxyUrl('http://proxy.corp.:8080')).toContain('trailing dot');
  });

  it('accepts percent-encoded hostname (URL constructor decodes it)', () => {
    // The URL constructor decodes %2e to '.' and produces a canonical hostname,
    // so proxy%2ecorp resolves to proxy.corp and passes all checks.
    expect(validateProxyUrl('http://proxy%2ecorp:8080')).toBeNull();
  });
});
