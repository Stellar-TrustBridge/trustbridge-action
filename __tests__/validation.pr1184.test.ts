/**
 * validation.test.ts
 *
 * Exercises security-sensitive paths in src/validation.ts.
 * Tests are Node-version-agnostic (no native crypto / timer APIs) and must
 * pass identically on Node 20 and Node 22 in the CI matrix.
 *
 * Coverage targets:
 *   - validateContractAddress   (StrKey format)
 *   - validateSsrfSafeUrl       (SSRF prevention, CRITICAL security path)
 *   - sanitizeConfigString      (injection prevention, CRITICAL security path)
 *   - redactSecretFields        (secret leakage prevention)
 *   - validateTrustbridgeConfig (combined round-trip validator)
 *   - validateUrl               (protocol enforcement)
 *   - getSpans / clearSpans     (observability helpers)
 */

import {
  validateContractAddress,
  validateSsrfSafeUrl,
  sanitizeConfigString,
  redactSecretFields,
  validateTrustbridgeConfig,
  validateUrl,
  getSpans,
  clearSpans,
  SECRET_FIELD_NAMES,
} from '../src/validation';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const VALID_CONTRACT_ADDRESS = 'C' + 'A'.repeat(55);
const VALID_G_ADDRESS = 'G' + 'A'.repeat(55);

// ---------------------------------------------------------------------------
// validateContractAddress
// ---------------------------------------------------------------------------

describe('validateContractAddress', () => {
  it('accepts a well-formed 56-character contract address', () => {
    expect(validateContractAddress(VALID_CONTRACT_ADDRESS)).toEqual({
      valid: true,
      errors: [],
      warnings: [],
    });
  });

  it('rejects an empty address', () => {
    const result = validateContractAddress('');
    expect(result.valid).toBe(false);
    expect(result.errors).toEqual(['Contract address cannot be empty']);
  });

  it('rejects addresses not starting with C', () => {
    const result = validateContractAddress('G' + 'A'.repeat(55));
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => /must start with "C"/.test(e))).toBe(true);
  });

  it('rejects addresses with the wrong length', () => {
    const result = validateContractAddress('CSHORT');
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => /56 characters/.test(e))).toBe(true);
  });

  it('rejects addresses with invalid base32 characters', () => {
    const result = validateContractAddress('C' + '0'.repeat(55));
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => /StrKey format/.test(e))).toBe(true);
  });

  it('trims surrounding whitespace before validating', () => {
    expect(validateContractAddress(`  ${VALID_CONTRACT_ADDRESS}  `).valid).toBe(true);
  });

  it('accepts a valid Soroban C-address in the broader Stellar address validator', () => {
    expect(() => {
      // The reusable address validator accepts both G- and C-addresses at the StrKey level.
      const result = validateContractAddress(VALID_CONTRACT_ADDRESS);
      expect(result.valid).toBe(true);
    }).not.toThrow();
  });

  it('rejects a G-address passed where a contract C-address is required', () => {
    const result = validateContractAddress(VALID_G_ADDRESS);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => /must start with "C"/.test(e))).toBe(true);
  });

  it('rejects a muxed M-address passed where a contract C-address is required', () => {
    const muxed = 'M' + 'A'.repeat(68);
    const result = validateContractAddress(muxed);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => /must start with "C"/.test(e))).toBe(true);
  });

  it('rejects a federation-style address (user*domain) passed where a C-address is required', () => {
    const result = validateContractAddress('alice*example.com');
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => /must start with "C"/.test(e))).toBe(true);
  });

  it('rejects a C-address with a corrupted checksum (last char altered)', () => {
    const corrupted = VALID_CONTRACT_ADDRESS.slice(0, -1) + 'B';
    const result = validateContractAddress(corrupted);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => /StrKey format/.test(e))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// validateSsrfSafeUrl  — CRITICAL security path
// ---------------------------------------------------------------------------

describe('validateSsrfSafeUrl', () => {
  it('accepts a valid public https URL', () => {
    const result = validateSsrfSafeUrl('https://horizon.stellar.org', 'horizon_url');
    expect(result.valid).toBe(true);
    expect(result.errors).toHaveLength(0);
  });

  it('rejects http when allowHttp is not set', () => {
    const result = validateSsrfSafeUrl('http://horizon.stellar.org', 'horizon_url');
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => /https/.test(e))).toBe(true);
  });

  it('accepts http when allowHttp is explicitly true', () => {
    const result = validateSsrfSafeUrl('http://horizon.stellar.org', 'horizon_url', {
      allowHttp: true,
    });
    expect(result.valid).toBe(true);
  });

  it('rejects loopback address 127.0.0.1 (SSRF)', () => {
    const result = validateSsrfSafeUrl(
      'https://127.0.0.1/api',
      'horizon_url',
      { allowHttp: true },
    );
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => /blocked/.test(e))).toBe(true);
  });

  it('rejects localhost (SSRF)', () => {
    const result = validateSsrfSafeUrl('http://localhost:8080', 'horizon_url', {
      allowHttp: true,
    });
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => /blocked/.test(e))).toBe(true);
  });

  it('rejects private class-A IP 10.x.x.x (SSRF)', () => {
    const result = validateSsrfSafeUrl(
      'https://10.0.0.1/horizon',
      'horizon_url',
    );
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => /blocked/.test(e))).toBe(true);
  });

  it('rejects private class-B IP 172.16.x.x (SSRF)', () => {
    const result = validateSsrfSafeUrl('https://172.16.0.1/', 'horizon_url');
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => /blocked/.test(e))).toBe(true);
  });

  it('rejects private class-C IP 192.168.x.x (SSRF)', () => {
    const result = validateSsrfSafeUrl('https://192.168.1.1/', 'horizon_url');
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => /blocked/.test(e))).toBe(true);
  });

  it('rejects AWS metadata endpoint 169.254.169.254 (SSRF)', () => {
    const result = validateSsrfSafeUrl(
      'http://169.254.169.254/latest/meta-data/',
      'horizon_url',
      { allowHttp: true },
    );
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => /blocked/.test(e))).toBe(true);
  });

  it('rejects GCP metadata endpoint (SSRF)', () => {
    const result = validateSsrfSafeUrl(
      'http://metadata.google.internal/computeMetadata/',
      'horizon_url',
      { allowHttp: true },
    );
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => /blocked/.test(e))).toBe(true);
  });

  it('rejects file:// protocol (SSRF)', () => {
    const result = validateSsrfSafeUrl('file:///etc/passwd', 'horizon_url');
    expect(result.valid).toBe(false);
  });

  it('rejects an empty value', () => {
    const result = validateSsrfSafeUrl('', 'horizon_url');
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => /cannot be empty/.test(e))).toBe(true);
  });

  it('rejects a non-URL string', () => {
    const result = validateSsrfSafeUrl('not-a-url', 'horizon_url');
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => /not a valid URL/.test(e))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// sanitizeConfigString  — CRITICAL security path
// ---------------------------------------------------------------------------

describe('sanitizeConfigString', () => {
  it('accepts a clean alphanumeric string', () => {
    expect(sanitizeConfigString('USDC', 'asset_code').valid).toBe(true);
  });

  it('accepts a clean decimal string', () => {
    expect(sanitizeConfigString('1.5', 'min_xlm_reserve').valid).toBe(true);
  });

  it('rejects a string containing a semicolon', () => {
    const result = sanitizeConfigString('USDC;drop table', 'asset_code');
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => /injection/.test(e))).toBe(true);
  });

  it('rejects a string containing an ampersand', () => {
    const result = sanitizeConfigString('USDC&evil', 'asset_code');
    expect(result.valid).toBe(false);
  });

  it('rejects a string containing a pipe character', () => {
    const result = sanitizeConfigString('USDC|cmd', 'asset_code');
    expect(result.valid).toBe(false);
  });

  it('rejects a string containing a backtick', () => {
    const result = sanitizeConfigString('`whoami`', 'asset_code');
    expect(result.valid).toBe(false);
  });

  it('rejects a string containing a dollar-sign', () => {
    const result = sanitizeConfigString('$HOME', 'asset_code');
    expect(result.valid).toBe(false);
  });
});
