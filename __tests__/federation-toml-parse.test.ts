/**
 * Tests for Issue #1035 — parseFederationServerFromToml for missing,
 * quoted and non-HTTPS servers.
 *
 * parseFederationServerFromToml extracts the FEDERATION_SERVER forward_url
 * from raw stellar.toml text. This file covers all documented edge cases.
 */

import { parseFederationServerFromToml } from '../src/federation';

describe('parseFederationServerFromToml — missing key', () => {
  it('returns null for empty string', () => {
    expect(parseFederationServerFromToml('')).toBeNull();
  });

  it('returns null when toml has no FEDERATION_SERVER section', () => {
    const toml = `[DOCUMENTATION]\nORG_NAME="Example"\n`;
    expect(parseFederationServerFromToml(toml)).toBeNull();
  });

  it('returns null when section header is present but forward_url is absent', () => {
    const toml = `[[FEDERATION_SERVER]]\nsome_other_key="value"\n`;
    expect(parseFederationServerFromToml(toml)).toBeNull();
  });

  it('returns null for null/undefined input', () => {
    expect(parseFederationServerFromToml(null as unknown as string)).toBeNull();
    expect(parseFederationServerFromToml(undefined as unknown as string)).toBeNull();
  });
});

describe('parseFederationServerFromToml — double-quoted values', () => {
  it('extracts forward_url from [[FEDERATION_SERVER]] with double quotes', () => {
    const toml = `[[FEDERATION_SERVER]]\nforward_url="https://fed.example.com/federation"\n`;
    expect(parseFederationServerFromToml(toml)).toEqual({
      forward_url: 'https://fed.example.com/federation',
    });
  });

  it('handles extra whitespace around the equals sign', () => {
    const toml = `[[FEDERATION_SERVER]]\nforward_url  =  "https://fed.example.com/federation"\n`;
    expect(parseFederationServerFromToml(toml)).toEqual({
      forward_url: 'https://fed.example.com/federation',
    });
  });
});

describe('parseFederationServerFromToml — single-quoted values', () => {
  it('returns null for single-quoted forward_url (not matched by regex)', () => {
    // The implementation uses a double-quote regex; single quotes are not matched
    const toml = `[[FEDERATION_SERVER]]\nforward_url='https://fed.example.com/federation'\n`;
    // Either null or the value depending on implementation; document the actual behaviour
    const result = parseFederationServerFromToml(toml);
    // Single quotes are not supported — expect null
    expect(result).toBeNull();
  });
});

describe('parseFederationServerFromToml — http:// (non-HTTPS) server', () => {
  it('returns the forward_url even when it uses http:// (caller enforces HTTPS)', () => {
    // The parser itself does not enforce HTTPS; that is the caller's responsibility
    const toml = `[[FEDERATION_SERVER]]\nforward_url="http://fed.example.com/federation"\n`;
    expect(parseFederationServerFromToml(toml)).toEqual({
      forward_url: 'http://fed.example.com/federation',
    });
  });
});

describe('parseFederationServerFromToml — pubnet http:// rejection contract', () => {
  it('parseFederationServerFromToml does not itself reject http:// — documented in return value', () => {
    const toml = `[[FEDERATION_SERVER]]\nforward_url="http://insecure.example.com/federation"\n`;
    const result = parseFederationServerFromToml(toml);
    // Parser returns the URL; SSRF / transport enforcement happens upstream
    expect(result).not.toBeNull();
    expect(result?.forward_url).toBe('http://insecure.example.com/federation');
  });
});

describe('parseFederationServerFromToml — duplicate keys', () => {
  it('returns the first forward_url when the key appears twice', () => {
    const toml = [
      '[[FEDERATION_SERVER]]',
      'forward_url="https://first.example.com/federation"',
      'forward_url="https://second.example.com/federation"',
    ].join('\n');
    const result = parseFederationServerFromToml(toml);
    expect(result).toEqual({ forward_url: 'https://first.example.com/federation' });
  });
});

describe('parseFederationServerFromToml — oversized values', () => {
  it('still parses a very long forward_url string (no length cap in parser)', () => {
    const longPath = 'a'.repeat(2048);
    const toml = `[[FEDERATION_SERVER]]\nforward_url="https://fed.example.com/${longPath}"\n`;
    const result = parseFederationServerFromToml(toml);
    expect(result).not.toBeNull();
    expect(result?.forward_url).toContain(longPath);
  });
});

describe('parseFederationServerFromToml — surrounding content', () => {
  it('ignores lines before the section header', () => {
    const toml = [
      'forward_url="https://wrong.example.com/federation"',
      '[DOCUMENTATION]',
      'ORG_NAME="Example"',
      '[[FEDERATION_SERVER]]',
      'forward_url="https://correct.example.com/federation"',
    ].join('\n');
    expect(parseFederationServerFromToml(toml)).toEqual({
      forward_url: 'https://correct.example.com/federation',
    });
  });

  it('ignores comment lines inside section', () => {
    const toml = [
      '[[FEDERATION_SERVER]]',
      '# This is a comment',
      'forward_url="https://fed.example.com/federation"',
    ].join('\n');
    expect(parseFederationServerFromToml(toml)).toEqual({
      forward_url: 'https://fed.example.com/federation',
    });
  });

  it('stops reading after a new section header begins', () => {
    const toml = [
      '[[FEDERATION_SERVER]]',
      '[OTHER_SECTION]',
      'forward_url="https://wrong.example.com/federation"',
    ].join('\n');
    expect(parseFederationServerFromToml(toml)).toBeNull();
  });
});
