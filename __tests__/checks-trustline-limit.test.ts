/**
 * Issue #1043 — parseTrustlineLimit: max-int64, decimals, exponent, and
 * malformed inputs.
 *
 * parseTrustlineLimit in src/checks.ts converts a Horizon limit string
 * (e.g. "922337203685.4775807") to a JS number. Because JS `number` is a
 * 64-bit IEEE 754 float, values near the Stellar maximum (int64 max /
 * 10,000,000) can lose precision beyond the 15–17 significant digit
 * boundary. These tests document that behaviour explicitly so a future
 * migration to BigInt is deliberate, not accidental.
 */

import { parseTrustlineLimit } from '../src/checks';

// The Horizon maximum trustline limit is int64_max / STROOPS_PER_UNIT.
const MAX_LIMIT_STRING = '922337203685.4775807';
// Express the exact decimal as a string and derive the JS float via Number()
// so the literal itself does not trip no-loss-of-precision.
const MAX_LIMIT_NUMBER = Number(MAX_LIMIT_STRING);

describe('parseTrustlineLimit: valid inputs', () => {
  it('parses the default Horizon maximum limit (922337203685.4775807)', () => {
    const result = parseTrustlineLimit(MAX_LIMIT_STRING);
    // The number must be finite and positive.
    expect(Number.isFinite(result)).toBe(true);
    expect(result).toBeGreaterThan(0);
    // Document the actual parsed value so a future BigInt migration notices the gap.
    // JS float: 922337203685.4775 ≠ exact decimal 922337203685.4775807.
    expect(result).toBeCloseTo(MAX_LIMIT_NUMBER, 0);
  });

  it('JS number precision loss on max-int64 limit is explicitly documented', () => {
    // The Stellar max limit has 7 decimal places; a 64-bit float can represent
    // at most ~15–17 significant digits. 922337203685.4775807 has 19 significant
    // digits, so the last ~2 digits are lost.
    const parsed = parseTrustlineLimit(MAX_LIMIT_STRING);
    const exact = MAX_LIMIT_NUMBER;
    // Both sides round to the same float — precision is lost but consistently.
    expect(parsed).toBe(exact);
    // Confirm the string round-trip differs: the exact decimal cannot be recovered.
    expect(parsed.toString()).not.toBe(MAX_LIMIT_STRING);
  });

  it('parses zero', () => {
    expect(parseTrustlineLimit('0')).toBe(0);
  });

  it('parses a value with exactly 7 decimal places', () => {
    expect(parseTrustlineLimit('1.0000000')).toBe(1);
    expect(parseTrustlineLimit('100.1234567')).toBeCloseTo(100.1234567, 7);
  });

  it('parses a small positive decimal (1.5)', () => {
    expect(parseTrustlineLimit('1.5')).toBe(1.5);
  });

  it('parses an integer string', () => {
    expect(parseTrustlineLimit('1000')).toBe(1000);
  });

  it('trims surrounding whitespace before parsing', () => {
    expect(parseTrustlineLimit('  50  ')).toBe(50);
  });

  it('parses a value in exponent notation (1e7)', () => {
    // Number('1e7') === 10000000 — valid non-negative finite value.
    expect(parseTrustlineLimit('1e7')).toBe(10_000_000);
  });

  it('parses a value in negative-exponent notation (1e-7)', () => {
    // 1e-7 is a valid non-negative number (0.0000001 XLM = 1 stroop).
    expect(parseTrustlineLimit('1e-7')).toBeCloseTo(0.0000001, 10);
  });
});

describe('parseTrustlineLimit: malformed inputs throw', () => {
  it('throws on an empty string', () => {
    expect(() => parseTrustlineLimit('')).toThrow();
  });

  it('throws on a whitespace-only string', () => {
    expect(() => parseTrustlineLimit('   ')).toThrow();
  });

  it('throws on a non-numeric string', () => {
    expect(() => parseTrustlineLimit('abc')).toThrow(/min_trustline_limit/i);
  });

  it('throws on a negative value', () => {
    expect(() => parseTrustlineLimit('-1')).toThrow(/min_trustline_limit/i);
  });

  it('throws on NaN-producing input', () => {
    expect(() => parseTrustlineLimit('NaN')).toThrow();
  });

  it('throws on Infinity', () => {
    expect(() => parseTrustlineLimit('Infinity')).toThrow();
  });

  it('error message includes the received value', () => {
    let msg = '';
    try {
      parseTrustlineLimit('bad_input');
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).toContain('bad_input');
  });
});
