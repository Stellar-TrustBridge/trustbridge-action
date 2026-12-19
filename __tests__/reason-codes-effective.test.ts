/**
 * Issue #1041 — effectiveReasonCode: valid results with no code, valid results
 * that carry a stale failure code, invalid results without a code (default
 * fallback), and deprecated alias window behavior.
 *
 * effectiveReasonCode in src/reasonCodes.ts decides which reason_code to
 * report for a ValidationResult-shaped object. It is the single source of
 * truth for the code that reaches action outputs and downstream consumers.
 */

import {
  effectiveReasonCode,
  deprecatedReasonCodesFor,
  REASON_CODE_ALIASES,
  type ReasonCode,
  type ReasonCodeAlias,
} from '../src/reasonCodes';

// ---------------------------------------------------------------------------
// effectiveReasonCode — core behavior
// ---------------------------------------------------------------------------

describe('effectiveReasonCode: valid results with no reason code', () => {
  it('returns SUCCESS when valid=true and reasonCode is undefined', () => {
    expect(effectiveReasonCode({ valid: true })).toBe('SUCCESS');
  });

  it('returns SUCCESS when valid=true and reasonCode is null-ish (undefined)', () => {
    const result: { reasonCode?: ReasonCode; valid: boolean } = { valid: true, reasonCode: undefined };
    expect(effectiveReasonCode(result)).toBe('SUCCESS');
  });
});

describe('effectiveReasonCode: valid results that carry a stale failure code', () => {
  // A result can be valid=true but still carry a non-SUCCESS reason_code when
  // a check path was refactored and the code was not cleared (stale code).
  // effectiveReasonCode must return the explicit code, not override with SUCCESS.
  it('returns the explicit code when valid=true and reasonCode is HOME_DOMAIN_MISMATCH', () => {
    expect(effectiveReasonCode({ valid: true, reasonCode: 'HOME_DOMAIN_MISMATCH' })).toBe('HOME_DOMAIN_MISMATCH');
  });

  it('returns the explicit code when valid=true and reasonCode is LABEL_SKIP', () => {
    expect(effectiveReasonCode({ valid: true, reasonCode: 'LABEL_SKIP' })).toBe('LABEL_SKIP');
  });

  it('returns the explicit code when valid=true and reasonCode is MAINTAINER_SKIPPED', () => {
    expect(effectiveReasonCode({ valid: true, reasonCode: 'MAINTAINER_SKIPPED' })).toBe('MAINTAINER_SKIPPED');
  });

  it('returns the explicit code when valid=true and reasonCode is CIRCUIT_OPEN', () => {
    expect(effectiveReasonCode({ valid: true, reasonCode: 'CIRCUIT_OPEN' })).toBe('CIRCUIT_OPEN');
  });

  it('returns SUCCESS explicitly when valid=true and reasonCode is SUCCESS', () => {
    expect(effectiveReasonCode({ valid: true, reasonCode: 'SUCCESS' })).toBe('SUCCESS');
  });
});

describe('effectiveReasonCode: invalid results with no code (fallback to FAILED)', () => {
  it('returns FAILED when valid=false and reasonCode is undefined', () => {
    expect(effectiveReasonCode({ valid: false })).toBe('FAILED');
  });

  it('returns FAILED when valid=false and reasonCode is undefined (explicit property)', () => {
    const result: { reasonCode?: ReasonCode; valid: boolean } = { valid: false, reasonCode: undefined };
    expect(effectiveReasonCode(result)).toBe('FAILED');
  });
});

describe('effectiveReasonCode: invalid results with an explicit code', () => {
  it('returns TRUSTLINE_MISSING when valid=false and reasonCode is TRUSTLINE_MISSING', () => {
    expect(effectiveReasonCode({ valid: false, reasonCode: 'TRUSTLINE_MISSING' })).toBe('TRUSTLINE_MISSING');
  });

  it('returns RESERVE_TOO_LOW when valid=false and reasonCode is RESERVE_TOO_LOW', () => {
    expect(effectiveReasonCode({ valid: false, reasonCode: 'RESERVE_TOO_LOW' })).toBe('RESERVE_TOO_LOW');
  });

  it('returns ACCOUNT_NOT_FUNDED when valid=false and reasonCode is ACCOUNT_NOT_FUNDED', () => {
    expect(effectiveReasonCode({ valid: false, reasonCode: 'ACCOUNT_NOT_FUNDED' })).toBe('ACCOUNT_NOT_FUNDED');
  });

  it('returns HORIZON_TIMEOUT when valid=false and reasonCode is HORIZON_TIMEOUT', () => {
    expect(effectiveReasonCode({ valid: false, reasonCode: 'HORIZON_TIMEOUT' })).toBe('HORIZON_TIMEOUT');
  });

  it('returns HORIZON_ERROR when valid=false and reasonCode is HORIZON_ERROR', () => {
    expect(effectiveReasonCode({ valid: false, reasonCode: 'HORIZON_ERROR' })).toBe('HORIZON_ERROR');
  });

  it('returns TLS_ERROR when valid=false and reasonCode is TLS_ERROR', () => {
    expect(effectiveReasonCode({ valid: false, reasonCode: 'TLS_ERROR' })).toBe('TLS_ERROR');
  });

  it('returns HOME_DOMAIN_MISMATCH when valid=false and reasonCode is HOME_DOMAIN_MISMATCH', () => {
    expect(effectiveReasonCode({ valid: false, reasonCode: 'HOME_DOMAIN_MISMATCH' })).toBe('HOME_DOMAIN_MISMATCH');
  });

  it('returns HOME_DOMAIN_MISSING when valid=false and reasonCode is HOME_DOMAIN_MISSING', () => {
    expect(effectiveReasonCode({ valid: false, reasonCode: 'HOME_DOMAIN_MISSING' })).toBe('HOME_DOMAIN_MISSING');
  });
});

// ---------------------------------------------------------------------------
// effectiveReasonCode: exhaustive code/validity matrix
// ---------------------------------------------------------------------------

describe('effectiveReasonCode: code-only takes precedence over validity (nullish ?? fallback)', () => {
  it('the ?? operator means explicit code always wins over the validity-derived fallback', () => {
    // This documents the implementation contract: reasonCode ?? (valid ? 'SUCCESS' : 'FAILED')
    // so a present (even unusual) code is always returned verbatim.
    expect(effectiveReasonCode({ valid: false, reasonCode: 'SUCCESS' })).toBe('SUCCESS');
    expect(effectiveReasonCode({ valid: true, reasonCode: 'FAILED' })).toBe('FAILED');
  });
});

// ---------------------------------------------------------------------------
// deprecatedReasonCodesFor — alias window behavior
// ---------------------------------------------------------------------------

describe('deprecatedReasonCodesFor: empty registry (REASON_CODE_ALIASES is currently empty)', () => {
  it('returns an empty array for SUCCESS when no aliases are registered', () => {
    expect(deprecatedReasonCodesFor('SUCCESS')).toEqual([]);
  });

  it('returns an empty array for FAILED when no aliases are registered', () => {
    expect(deprecatedReasonCodesFor('FAILED')).toEqual([]);
  });

  it('REASON_CODE_ALIASES is empty per the current catalog', () => {
    expect(REASON_CODE_ALIASES).toHaveLength(0);
  });
});

describe('deprecatedReasonCodesFor: synthetic alias inside the deprecation window', () => {
  const fakeAlias: ReasonCodeAlias = {
    deprecated: 'OLD_TRUSTLINE_MISSING',
    canonical: 'TRUSTLINE_MISSING',
    deprecatedOn: '2025-01-01',
    removeAfter: '2099-12-31',
  };
  const aliases = [fakeAlias] as const;

  it('returns the deprecated name when today is inside the window', () => {
    const inWindow = new Date('2026-01-01T00:00:00Z');
    expect(deprecatedReasonCodesFor('TRUSTLINE_MISSING', inWindow, aliases)).toEqual([
      'OLD_TRUSTLINE_MISSING',
    ]);
  });

  it('returns empty array when today is before the window opens', () => {
    const before = new Date('2024-12-31T00:00:00Z');
    expect(deprecatedReasonCodesFor('TRUSTLINE_MISSING', before, aliases)).toEqual([]);
  });

  it('returns empty array when today is after the window closes', () => {
    const after = new Date('2100-01-01T00:00:00Z');
    expect(deprecatedReasonCodesFor('TRUSTLINE_MISSING', after, aliases)).toEqual([]);
  });

  it('returns empty array for a different canonical code (alias is code-specific)', () => {
    const inWindow = new Date('2026-01-01T00:00:00Z');
    expect(deprecatedReasonCodesFor('RESERVE_TOO_LOW', inWindow, aliases)).toEqual([]);
  });

  it('returns multiple deprecated names when two aliases share the same canonical', () => {
    const twoAliases: readonly ReasonCodeAlias[] = [
      fakeAlias,
      {
        deprecated: 'ANOTHER_OLD_MISSING',
        canonical: 'TRUSTLINE_MISSING',
        deprecatedOn: '2025-01-01',
        removeAfter: '2099-12-31',
      },
    ];
    const inWindow = new Date('2026-01-01T00:00:00Z');
    const result = deprecatedReasonCodesFor('TRUSTLINE_MISSING', inWindow, twoAliases);
    expect(result).toHaveLength(2);
    expect(result).toContain('OLD_TRUSTLINE_MISSING');
    expect(result).toContain('ANOTHER_OLD_MISSING');
  });
});

describe('deprecatedReasonCodesFor: boundary days', () => {
  const alias: ReasonCodeAlias = {
    deprecated: 'BOUNDARY_OLD_CODE',
    canonical: 'SUCCESS',
    deprecatedOn: '2026-06-01',
    removeAfter: '2026-08-31',
  };
  const aliases = [alias] as const;

  it('returns the deprecated name on deprecatedOn day (inclusive)', () => {
    const onStart = new Date('2026-06-01T00:00:00Z');
    expect(deprecatedReasonCodesFor('SUCCESS', onStart, aliases)).toEqual(['BOUNDARY_OLD_CODE']);
  });

  it('returns the deprecated name on removeAfter day (inclusive)', () => {
    const onEnd = new Date('2026-08-31T00:00:00Z');
    expect(deprecatedReasonCodesFor('SUCCESS', onEnd, aliases)).toEqual(['BOUNDARY_OLD_CODE']);
  });

  it('returns empty on the day after removeAfter', () => {
    const after = new Date('2026-09-01T00:00:00Z');
    expect(deprecatedReasonCodesFor('SUCCESS', after, aliases)).toEqual([]);
  });

  it('returns empty on the day before deprecatedOn', () => {
    const before = new Date('2026-05-31T00:00:00Z');
    expect(deprecatedReasonCodesFor('SUCCESS', before, aliases)).toEqual([]);
  });
});
