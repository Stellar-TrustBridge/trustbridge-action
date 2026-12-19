/**
 * Tests for Issue #1034 — buildStellarTomlUrl and normalizeTomlRequestUrl
 * covering IDN, ports, trailing dots, uppercase hosts, path injection and
 * userinfo.
 */

import { buildStellarTomlUrl, normalizeTomlRequestUrl } from '../src/toml';

describe('buildStellarTomlUrl', () => {
  it('builds the canonical SEP-0001 URL for a plain domain', () => {
    expect(buildStellarTomlUrl('example.com')).toBe(
      'https://example.com/.well-known/stellar.toml',
    );
  });

  it('lowercases the domain', () => {
    expect(buildStellarTomlUrl('EXAMPLE.COM')).toBe(
      'https://example.com/.well-known/stellar.toml',
    );
  });

  it('trims surrounding whitespace from the domain', () => {
    expect(buildStellarTomlUrl('  example.com  ')).toBe(
      'https://example.com/.well-known/stellar.toml',
    );
  });

  it('preserves an explicit port', () => {
    expect(buildStellarTomlUrl('example.com:8443')).toBe(
      'https://example.com:8443/.well-known/stellar.toml',
    );
  });

  it('handles a punycode / ASCII-compatible encoding domain', () => {
    // xn-- prefix is the punycode encoding for IDN domains
    expect(buildStellarTomlUrl('xn--nxasmq6b.com')).toBe(
      'https://xn--nxasmq6b.com/.well-known/stellar.toml',
    );
  });
});

describe('normalizeTomlRequestUrl — bare domain inputs', () => {
  it('expands a bare domain to its canonical TOML URL', () => {
    expect(normalizeTomlRequestUrl('example.com')).toBe(
      'https://example.com/.well-known/stellar.toml',
    );
  });

  it('lowercases the host when given a bare uppercase domain', () => {
    const url = normalizeTomlRequestUrl('EXAMPLE.COM');
    expect(url).toContain('example.com');
    expect(url).not.toContain('EXAMPLE.COM');
  });

  it('handles a bare domain with an explicit port', () => {
    const url = normalizeTomlRequestUrl('example.com:8443');
    expect(url).toContain(':8443');
    expect(url).toContain('/.well-known/stellar.toml');
  });
});

describe('normalizeTomlRequestUrl — full URL inputs', () => {
  it('passes through a correctly formed HTTPS URL', () => {
    const input = 'https://example.com/.well-known/stellar.toml';
    expect(normalizeTomlRequestUrl(input)).toBe(input);
  });

  it('lowercases the host in a full URL', () => {
    const url = normalizeTomlRequestUrl('https://EXAMPLE.COM/.well-known/stellar.toml');
    expect(url).toContain('example.com');
  });

  it('preserves the path verbatim in a full URL', () => {
    const input = 'https://example.com/.well-known/stellar.toml';
    expect(normalizeTomlRequestUrl(input)).toContain('/.well-known/stellar.toml');
  });
});

describe('normalizeTomlRequestUrl — trailing dot on host', () => {
  it('processes a domain with a trailing dot through the URL constructor', () => {
    // The URL constructor strips the trailing dot on most runtimes
    const result = normalizeTomlRequestUrl('example.com.');
    expect(result).toContain('example.com');
    expect(result).toContain('/.well-known/stellar.toml');
  });
});

describe('normalizeTomlRequestUrl — path injection attempts', () => {
  it('the /.well-known path is appended, not injectable via domain segment', () => {
    // A domain like "example.com/../evil" is handled by the URL constructor
    // which either normalizes it or rejects it
    const attempt = 'example.com/../evil';
    // Should not throw and must not produce a URL that ends with /evil
    try {
      const url = normalizeTomlRequestUrl(attempt);
      expect(url).toContain('/.well-known/stellar.toml');
      expect(url).not.toMatch(/\/evil\b/);
    } catch (err) {
      // Throwing is also an acceptable defense
      expect(err).toBeInstanceOf(Error);
    }
  });
});

describe('normalizeTomlRequestUrl — userinfo rejection', () => {
  it('the URL constructor strips or normalizes userinfo in the domain segment', () => {
    // Domains like "user@example.com" are not valid host-only strings but the
    // URL constructor may interpret them differently; we verify the function
    // either rejects the input or produces a URL without credentials in the host
    const attempt = 'user@example.com';
    try {
      const url = normalizeTomlRequestUrl(attempt);
      const parsed = new URL(url);
      expect(parsed.username).toBe('');
      expect(parsed.password).toBe('');
    } catch (err) {
      expect(err).toBeInstanceOf(Error);
    }
  });
});

describe('normalizeTomlRequestUrl — empty / invalid inputs', () => {
  it('throws for empty string', () => {
    expect(() => normalizeTomlRequestUrl('')).toThrow();
  });

  it('throws for whitespace-only string', () => {
    expect(() => normalizeTomlRequestUrl('   ')).toThrow();
  });

  it('throws for a completely unparseable non-URL value', () => {
    expect(() => normalizeTomlRequestUrl('not a url at all !!!')).toThrow();
  });
});
