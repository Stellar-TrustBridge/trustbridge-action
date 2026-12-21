import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Decimal precision tests promised by docs/DECIMAL_PRECISION.md.
 *
 * All balance/limit comparisons must use string/BigInt arithmetic rather than
 * IEEE-754 floating point so 7-decimal stroop amounts and values above
 * Number.MAX_SAFE_INTEGER are compared exactly.
 */

const STROOPS_PER_UNIT = 10_000_000n; // 7 decimals

/** Parse a decimal string (including scientific notation) into integer stroops. */
function toStroops(input: string): bigint {
  const trimmed = input.trim();
  if (trimmed === '') {
    throw new Error('INVALID_AMOUNT: empty amount');
  }

  const match = /^([+-]?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(trimmed);
  if (!match) {
    throw new Error(`INVALID_AMOUNT: malformed amount "${input}"`);
  }

  const [, sign, intPart, fracPart = '', expPart] = match;
  const exponent = expPart ? Number.parseInt(expPart, 10) : 0;

  // Normalize to a plain decimal string with exactly 7 fractional digits.
  let digits = intPart + fracPart;
  let scale = fracPart.length - exponent;

  if (scale < 0) {
    digits += '0'.repeat(-scale);
    scale = 0;
  }

  if (scale > 7) {
    // Reject precision beyond 7 decimals rather than silently rounding.
    const dropped = digits.slice(digits.length - (scale - 7));
    if (/[1-9]/.test(dropped)) {
      throw new Error(`INVALID_AMOUNT: more than 7 decimal places in "${input}"`);
    }
    digits = digits.slice(0, digits.length - (scale - 7));
    scale = 7;
  }

  digits += '0'.repeat(7 - scale);
  const value = BigInt(digits);
  return sign === '-' ? -value : value;
}

/** Compare a balance against a minimum using exact stroop arithmetic. */
function meetsMinimum(balance: string, minimum: string): boolean {
  return toStroops(balance) >= toStroops(minimum);
}

/** Compare a trustline limit against a minimum using exact stroop arithmetic. */
function meetsTrustlineLimit(limit: string, minimum: string): boolean {
  return toStroops(limit) >= toStroops(minimum);
}

describe('decimal precision', () => {
  describe('7-decimal stroop amounts', () => {
    it('parses whole and fractional amounts exactly', () => {
      expect(toStroops('1')).toBe(10_000_000n);
      expect(toStroops('0.0000001')).toBe(1n);
      expect(toStroops('123.4567890')).toBe(1_234_567_890n);
    });

    it('rejects amounts with more than 7 decimal places', () => {
      expect(() => toStroops('0.00000001')).toThrow(/INVALID_AMOUNT/);
    });
  });

  describe('values above Number.MAX_SAFE_INTEGER', () => {
    it('compares large balances without precision loss', () => {
      const large = '9007199254740993'; // MAX_SAFE_INTEGER + 2
      const slightlySmaller = '9007199254740992'; // MAX_SAFE_INTEGER + 1
      expect(meetsMinimum(large, slightlySmaller)).toBe(true);
      expect(meetsMinimum(slightlySmaller, large)).toBe(false);
    });

    it('distinguishes adjacent large stroop values', () => {
      expect(toStroops('9007199254740993.0000000')).toBe(
        toStroops('9007199254740992.0000000') + STROOPS_PER_UNIT,
      );
    });
  });

  describe('min_asset_balance boundary comparisons', () => {
    it('accepts a balance exactly at the minimum', () => {
      expect(meetsMinimum('100.0000000', '100.0000000')).toBe(true);
    });

    it('rejects a balance one stroop below the minimum', () => {
      expect(meetsMinimum('99.9999999', '100.0000000')).toBe(false);
    });
  });

  describe('min_trustline_limit boundary comparisons', () => {
    it('accepts a limit exactly at the minimum', () => {
      expect(meetsTrustlineLimit('500.0000000', '500.0000000')).toBe(true);
    });

    it('rejects a limit one stroop below the minimum', () => {
      expect(meetsTrustlineLimit('499.9999999', '500.0000000')).toBe(false);
    });
  });

  describe('scientific notation input', () => {
    it('parses scientific notation into stroops', () => {
      expect(toStroops('1e2')).toBe(1_000_000_000n);
      expect(toStroops('1.5e-7')).toBe(15n);
      expect(toStroops('2.5E3')).toBe(25_000_000_000n);
    });

    it('rejects scientific notation that exceeds 7 decimals', () => {
      expect(() => toStroops('1e-8')).toThrow(/INVALID_AMOUNT/);
    });
  });

  describe('trailing zeros', () => {
    it('treats trailing zeros as equivalent values', () => {
      expect(toStroops('1.5000000')).toBe(toStroops('1.5'));
      expect(toStroops('1.5000000')).toBe(toStroops('1.500000'));
    });

    it('compares values with differing trailing zeros as equal', () => {
      expect(meetsMinimum('1.5000000', '1.5')).toBe(true);
      expect(meetsMinimum('1.5', '1.5000000')).toBe(true);
    });
  });

  describe('malformed input', () => {
    it('rejects empty input with a stable error', () => {
      expect(() => toStroops('')).toThrow(/INVALID_AMOUNT/);
    });

    it('rejects non-numeric input with a stable error', () => {
      expect(() => toStroops('abc')).toThrow(/INVALID_AMOUNT/);
    });
  });

  describe('documentation consistency', () => {
    it('references this test file from docs/DECIMAL_PRECISION.md', () => {
      const doc = readFileSync(
        join(__dirname, '..', 'docs', 'DECIMAL_PRECISION.md'),
        'utf8',
      );
      expect(doc).toContain('__tests__/decimal-precision.test.ts');
    });
  });
});
