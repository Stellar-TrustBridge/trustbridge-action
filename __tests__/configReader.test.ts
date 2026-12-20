/**
 * Tests for Issue #45 — trustbridge.yml consumer config reader.
 *
 * Covers:
 *   - parseSimpleYaml: flat key/value parsing (strings, booleans, numbers, comments)
 *   - readTrustbridgeConfig: file-not-found, successful read, validation errors,
 *     path traversal guard
 *   - validateTrustbridgeConfig (via validation.ts): SSRF blocking, injection
 *     rejection, secret field redaction, C-address / G-address issuer validation
 *   - sanitizeConfigString: injection pattern detection
 *   - validateSsrfSafeUrl: protocol and private-IP enforcement
 *   - redactSecretFields: secret key masking
 *   - mergeConsumerConfig: precedence rules
 */

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import {
  parseSimpleYaml,
  readTrustbridgeConfig,
  readTrustbridgeConfigs,
  mergeConsumerConfig,
} from '../src/configReader';
import {
  validateSsrfSafeUrl,
  sanitizeConfigString,
  redactSecretFields,
  validateTrustbridgeConfig,
  SECRET_FIELD_NAMES,
} from '../src/validation';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Write a temp file and return its path + dir. */
function writeTempFileInDir(
  content: string,
  filename = '.trustbridge.yml',
): { filePath: string; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-test-'));
  const filePath = path.join(dir, filename);
  fs.writeFileSync(filePath, content, 'utf8');
  return { filePath, dir };
}

const VALID_G_ISSUER = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
const VALID_C_ISSUER = 'C' + 'A'.repeat(55);

// ---------------------------------------------------------------------------
// parseSimpleYaml
// ---------------------------------------------------------------------------
describe('parseSimpleYaml', () => {
  it('parses unquoted string values', () => {
    const result = parseSimpleYaml('horizon_url: https://horizon.stellar.org');
    expect(result.horizon_url).toBe('https://horizon.stellar.org');
  });

  it('parses double-quoted string values', () => {
    const result = parseSimpleYaml('asset_code: "USDC"');
    expect(result.asset_code).toBe('USDC');
  });

  it('parses single-quoted string values', () => {
    const result = parseSimpleYaml("asset_code: 'USDC'");
    expect(result.asset_code).toBe('USDC');
  });

  it('parses boolean true', () => {
    const result = parseSimpleYaml('fail_on_missing: true');
    expect(result.fail_on_missing).toBe(true);
  });

  it('parses boolean false', () => {
    const result = parseSimpleYaml('fail_on_missing: false');
    expect(result.fail_on_missing).toBe(false);
  });

  it('parses boolean case-insensitively', () => {
    expect(parseSimpleYaml('x: True').x).toBe(true);
    expect(parseSimpleYaml('x: FALSE').x).toBe(false);
  });

  it('parses numeric values', () => {
    const result = parseSimpleYaml('horizon_timeout_ms: 15000');
    expect(result.horizon_timeout_ms).toBe(15000);
  });

  it('strips inline comments', () => {
    const result = parseSimpleYaml('asset_code: USDC # default asset');
    expect(result.asset_code).toBe('USDC');
  });

  it('ignores full-line comments', () => {
    const yaml = `# This is a comment\nasset_code: USDC`;
    const result = parseSimpleYaml(yaml);
    expect(result.asset_code).toBe('USDC');
    expect(Object.keys(result)).toEqual(['asset_code']);
  });

  it('ignores blank lines', () => {
    const yaml = `\nasset_code: USDC\n\nfail_on_missing: false\n`;
    const result = parseSimpleYaml(yaml);
    expect(result.asset_code).toBe('USDC');
    expect(result.fail_on_missing).toBe(false);
  });

  it('parses multiple keys', () => {
    const yaml = [
      'horizon_url: https://horizon.stellar.org',
      'asset_code: USDC',
      'fail_on_missing: true',
    ].join('\n');
    const result = parseSimpleYaml(yaml);
    expect(result.horizon_url).toBe('https://horizon.stellar.org');
    expect(result.asset_code).toBe('USDC');
    expect(result.fail_on_missing).toBe(true);
  });

  it('returns null for empty / null values', () => {
    expect(parseSimpleYaml('x: null').x).toBeNull();
    expect(parseSimpleYaml('x: ~').x).toBeNull();
    expect(parseSimpleYaml('x:').x).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// validateSsrfSafeUrl
// ---------------------------------------------------------------------------
describe('validateSsrfSafeUrl', () => {
  it('accepts a valid public https URL', () => {
    const r = validateSsrfSafeUrl('https://horizon.stellar.org', 'horizon_url');
    expect(r.valid).toBe(true);
  });

  it('accepts http when allowHttp is true', () => {
    const r = validateSsrfSafeUrl('http://horizon-testnet.stellar.org', 'horizon_url', {
      allowHttp: true,
    });
    expect(r.valid).toBe(true);
  });

  it('rejects http when allowHttp is false (default)', () => {
    const r = validateSsrfSafeUrl('http://horizon.stellar.org', 'horizon_url');
    expect(r.valid).toBe(false);
    expect(r.errors[0]).toMatch(/https/);
  });

  it('rejects loopback 127.x.x.x', () => {
    const r = validateSsrfSafeUrl('https://127.0.0.1/api', 'horizon_url', { allowHttp: true });
    expect(r.valid).toBe(false);
    expect(r.errors[0]).toMatch(/blocked/i);
  });

  it('rejects localhost', () => {
    const r = validateSsrfSafeUrl('http://localhost:8080', 'horizon_url', { allowHttp: true });
    expect(r.valid).toBe(false);
    expect(r.errors[0]).toMatch(/blocked/i);
  });

  it('rejects private class-A (10.x.x.x)', () => {
    const r = validateSsrfSafeUrl('https://10.0.0.1', 'horizon_url', { allowHttp: true });
    expect(r.valid).toBe(false);
    expect(r.errors[0]).toMatch(/blocked/i);
  });

  it('rejects private class-B (172.16-31.x.x)', () => {
    const r = validateSsrfSafeUrl('https://172.16.0.1', 'horizon_url', { allowHttp: true });
    expect(r.valid).toBe(false);
    expect(r.errors[0]).toMatch(/blocked/i);
  });

  it('does not block 172.15.x.x (outside class-B range)', () => {
    const r = validateSsrfSafeUrl('https://172.15.0.1', 'horizon_url', { allowHttp: true });
    expect(r.valid).toBe(true);
  });

  it('rejects private class-C (192.168.x.x)', () => {
    const r = validateSsrfSafeUrl('https://192.168.1.1', 'horizon_url', { allowHttp: true });
    expect(r.valid).toBe(false);
    expect(r.errors[0]).toMatch(/blocked/i);
  });

  it('rejects AWS metadata endpoint (169.254.169.254)', () => {
    const r = validateSsrfSafeUrl('http://169.254.169.254/latest/meta-data/', 'horizon_url', {
      allowHttp: true,
    });
    expect(r.valid).toBe(false);
    expect(r.errors[0]).toMatch(/blocked/i);
  });

  it('rejects file:// URLs', () => {
    const r = validateSsrfSafeUrl('file:///etc/passwd', 'horizon_url', { allowHttp: true });
    expect(r.valid).toBe(false);
  });

  it('rejects malformed URLs', () => {
    const r = validateSsrfSafeUrl('not-a-url', 'horizon_url');
    expect(r.valid).toBe(false);
    expect(r.errors[0]).toMatch(/not a valid URL/i);
  });

  it('rejects empty string', () => {
    const r = validateSsrfSafeUrl('', 'horizon_url');
    expect(r.valid).toBe(false);
    expect(r.errors[0]).toMatch(/cannot be empty/i);
  });
});

// ---------------------------------------------------------------------------
// sanitizeConfigString
// ---------------------------------------------------------------------------
describe('sanitizeConfigString', () => {
  it('accepts clean alphanumeric strings', () => {
    expect(sanitizeConfigString('USDC', 'asset_code').valid).toBe(true);
  });

  it('accepts strings with hyphens and dots', () => {
    expect(sanitizeConfigString('horizon-testnet.stellar.org', 'field').valid).toBe(true);
  });

  it('rejects strings containing semicolons', () => {
    const r = sanitizeConfigString('USDC; rm -rf /', 'asset_code');
    expect(r.valid).toBe(false);
    expect(r.errors[0]).toMatch(/injection/i);
  });

  it('rejects strings containing backticks', () => {
    const r = sanitizeConfigString('`whoami`', 'asset_code');
    expect(r.valid).toBe(false);
  });

  it('rejects strings containing command substitution', () => {
    const r = sanitizeConfigString('$(cat /etc/passwd)', 'asset_code');
    expect(r.valid).toBe(false);
  });

  it('rejects strings containing pipe characters', () => {
    const r = sanitizeConfigString('USDC | cat', 'asset_code');
    expect(r.valid).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// redactSecretFields
// ---------------------------------------------------------------------------
describe('redactSecretFields', () => {
  it('masks known secret field names', () => {
    const input: Record<string, unknown> = {};
    for (const name of SECRET_FIELD_NAMES) {
      input[name] = 'super-secret-value';
    }
    const out = redactSecretFields(input);
    for (const name of SECRET_FIELD_NAMES) {
      expect(out[name]).not.toBe('super-secret-value');
    }
  });

  it('leaves non-secret fields untouched', () => {
    const out = redactSecretFields({ asset_code: 'USDC' });
    expect(out.asset_code).toBe('USDC');
  });
});

// ---------------------------------------------------------------------------
// validateTrustbridgeConfig
// ---------------------------------------------------------------------------
describe('validateTrustbridgeConfig', () => {
  it('accepts a minimal valid config', () => {
    const r = validateTrustbridgeConfig({
      horizon_url: 'https://horizon.stellar.org',
      asset_code: 'USDC',
      issuer: VALID_G_ISSUER,
    });
    expect(r.valid).toBe(true);
  });

  it('rejects an invalid issuer address', () => {
    const r = validateTrustbridgeConfig({
      horizon_url: 'https://horizon.stellar.org',
      asset_code: 'USDC',
      issuer: 'not-an-issuer',
    });
    expect(r.valid).toBe(false);
  });

  it('accepts a valid C-address issuer', () => {
    const r = validateTrustbridgeConfig({
      horizon_url: 'https://horizon.stellar.org',
      asset_code: 'USDC',
      issuer: VALID_C_ISSUER,
    });
    expect(r.valid).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// readTrustbridgeConfig
// ---------------------------------------------------------------------------
describe('readTrustbridgeConfig', () => {
  it('returns not-found when the config file does not exist', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-missing-'));
    const result = readTrustbridgeConfig(path.join(dir, '.trustbridge.yml'));
    expect(result.found).toBe(false);
  });

  it('reads and parses a valid YAML config file', () => {
    const { filePath } = writeTempFileInDir(
      [
        'horizon_url: https://horizon.stellar.org',
        'asset_code: USDC',
        `issuer: ${VALID_G_ISSUER}`,
      ].join('\n'),
    );
    const result = readTrustbridgeConfig(filePath);
    expect(result.found).toBe(true);
    expect(result.config?.asset_code).toBe('USDC');
  });

  it('reads and parses a valid JSON config file', () => {
    const { filePath } = writeTempFileInDir(
      JSON.stringify({
        horizon_url: 'https://horizon.stellar.org',
        asset_code: 'USDC',
        issuer: VALID_G_ISSUER,
      }),
      '.trustbridge.json',
    );
    const result = readTrustbridgeConfig(filePath);
    expect(result.found).toBe(true);
    expect(result.config?.asset_code).toBe('USDC');
  });

  it('reports an error for malformed JSON config files', () => {
    const { filePath } = writeTempFileInDir('{ not valid json', '.trustbridge.json');
    const result = readTrustbridgeConfig(filePath);
    expect(result.found).toBe(true);
    expect(result.valid).toBe(false);
    expect(result.errors.length).toBeGreaterThan(0);
  });

  it('rejects unknown keys in strict mode', () => {
    const { filePath } = writeTempFileInDir(
      [
        'horizon_url: https://horizon.stellar.org',
        'asset_code: USDC',
        `issuer: ${VALID_G_ISSUER}`,
        'totally_unknown_key: nope',
      ].join('\n'),
    );
    const result = readTrustbridgeConfig(filePath, { strict: true });
    expect(result.valid).toBe(false);
    expect(result.errors.join(' ')).toMatch(/unknown/i);
  });

  it('ignores unknown keys when not in strict mode', () => {
    const { filePath } = writeTempFileInDir(
      [
        'horizon_url: https://horizon.stellar.org',
        'asset_code: USDC',
        `issuer: ${VALID_G_ISSUER}`,
        'totally_unknown_key: nope',
      ].join('\n'),
    );
    const result = readTrustbridgeConfig(filePath);
    expect(result.valid).toBe(true);
  });

  it('rejects path traversal attempts', () => {
    const result = readTrustbridgeConfig('../../etc/passwd');
    expect(result.found).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// readTrustbridgeConfigs
// ---------------------------------------------------------------------------
describe('readTrustbridgeConfigs', () => {
  it('returns an empty list when no config files exist', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-none-'));
    const results = readTrustbridgeConfigs(dir);
    expect(results).toEqual([]);
  });

  it('reads multiple config files from a directory', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-multi-'));
    fs.writeFileSync(
      path.join(dir, '.trustbridge.yml'),
      `horizon_url: https://horizon.stellar.org\nasset_code: USDC\nissuer: ${VALID_G_ISSUER}\n`,
      'utf8',
    );
    fs.writeFileSync(
      path.join(dir, '.trustbridge.json'),
      JSON.stringify({
        horizon_url: 'https://horizon.stellar.org',
        asset_code: 'USDC',
        issuer: VALID_G_ISSUER,
      }),
      'utf8',
    );
    const results = readTrustbridgeConfigs(dir);
    expect(results.length).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// mergeConsumerConfig
// ---------------------------------------------------------------------------
describe('mergeConsumerConfig', () => {
  it('prefers action inputs over config file values', () => {
    const merged = mergeConsumerConfig(
      { asset_code: 'USDC', horizon_url: 'https://horizon.stellar.org' },
      { asset_code: 'EURC' },
    );
    expect(merged.asset_code).toBe('EURC');
    expect(merged.horizon_url).toBe('https://horizon.stellar.org');
  });

  it('falls back to config file values when inputs are absent', () => {
    const merged = mergeConsumerConfig(
      { asset_code: 'USDC' },
      {},
    );
    expect(merged.asset_code).toBe('USDC');
  });

  it('ignores undefined input values', () => {
    const merged = mergeConsumerConfig(
      { asset_code: 'USDC' },
      { asset_code: undefined },
    );
    expect(merged.asset_code).toBe('USDC');
  });
});
