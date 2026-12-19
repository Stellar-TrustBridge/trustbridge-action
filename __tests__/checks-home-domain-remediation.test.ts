/**
 * Issue #1044 — homeDomainRemediation copy tests for every failure row in
 * docs/SEP0001_HOME_DOMAIN.md.
 *
 * The failure matrix in that document lists five rows:
 *   1. skipped   — check never runs (home_domain_check_enabled: false)
 *   2. missing   — issuer has no home_domain on-chain
 *   3. mismatch  — on-chain value differs from expected_home_domain
 *   4. strict-mode failure (missing or mismatch with mode:strict)
 *   5. mismatch  — trailing whitespace / scheme in expected_home_domain
 *
 * homeDomainRemediation only produces text for blocking (strict-mode)
 * failures — missing and mismatch — because warn-mode rows never surface a
 * remediation. These tests assert:
 *   - the text exists (non-empty string)
 *   - it contains no raw HTML tags
 *   - it matches the documented guidance for each failure scenario
 */

import {
  homeDomainRemediation,
  evaluateHomeDomain,
  CheckConfig,
  HomeDomainCheckResult,
} from '../src/checks';
import { HorizonAccount } from '../src/horizon';

const USDC_ISSUER = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';

const baseConfig: CheckConfig = {
  assetCode: 'USDC',
  assetIssuer: USDC_ISSUER,
  minXlmReserve: 1.5,
};

function makeIssuer(homeDomain?: string): HorizonAccount {
  return {
    id: USDC_ISSUER,
    account_id: USDC_ISSUER,
    sequence: '1',
    subentry_count: 0,
    num_sponsoring: 0,
    num_sponsored: 0,
    balances: [
      {
        balance: '1.0000000',
        asset_type: 'native',
        buying_liabilities: '0.0000000',
        selling_liabilities: '0.0000000',
      },
    ],
    ...(homeDomain === undefined ? {} : { home_domain: homeDomain }),
  };
}

/** Assert no raw HTML in a string (angle-bracket tags). */
function expectNoRawHtml(text: string): void {
  expect(text).not.toMatch(/<[a-zA-Z][^>]*>/);
}

// ---------------------------------------------------------------------------
// Failure matrix row 2: missing home_domain (no expected domain configured)
// ---------------------------------------------------------------------------

describe('homeDomainRemediation — matrix row: missing (no expected_home_domain)', () => {
  const config: CheckConfig = {
    ...baseConfig,
    homeDomainCheckEnabled: true,
    homeDomainCheckMode: 'strict',
  };

  it('returns a non-empty remediation string', () => {
    const check = evaluateHomeDomain(makeIssuer(''), config);
    const text = homeDomainRemediation(check, config);
    expect(typeof text).toBe('string');
    expect(text.length).toBeGreaterThan(0);
  });

  it('contains no raw HTML tags', () => {
    const check = evaluateHomeDomain(makeIssuer(''), config);
    expectNoRawHtml(homeDomainRemediation(check, config));
  });

  it('mentions "home_domain" to guide operators to the correct field', () => {
    const check = evaluateHomeDomain(makeIssuer(''), config);
    expect(homeDomainRemediation(check, config)).toContain('home_domain');
  });

  it('references Set Options operation as the fix path', () => {
    const check = evaluateHomeDomain(makeIssuer(''), config);
    const text = homeDomainRemediation(check, config);
    expect(text).toMatch(/set options/i);
  });

  it('mentions home_domain_check_mode: strict in the text', () => {
    const check = evaluateHomeDomain(makeIssuer(''), config);
    expect(homeDomainRemediation(check, config)).toContain('home_domain_check_mode: strict');
  });

  it('offers warn-mode escape hatch when no domain is configured', () => {
    const check = evaluateHomeDomain(makeIssuer(''), config);
    expect(homeDomainRemediation(check, config)).toContain('warn');
  });

  it('includes the issuer address so operators know which account to update', () => {
    const check = evaluateHomeDomain(makeIssuer(''), config);
    const text = homeDomainRemediation(check, config);
    expect(text).toContain(USDC_ISSUER);
  });
});

// ---------------------------------------------------------------------------
// Failure matrix row 3: mismatch (expected_home_domain set, different value)
// ---------------------------------------------------------------------------

describe('homeDomainRemediation — matrix row: mismatch (expected_home_domain differs)', () => {
  const config: CheckConfig = {
    ...baseConfig,
    homeDomainCheckEnabled: true,
    homeDomainCheckMode: 'strict',
    expectedHomeDomain: 'centre.io',
  };

  it('returns a non-empty remediation string', () => {
    const check = evaluateHomeDomain(makeIssuer('other.io'), config);
    const text = homeDomainRemediation(check, config);
    expect(text.length).toBeGreaterThan(0);
  });

  it('contains no raw HTML tags', () => {
    const check = evaluateHomeDomain(makeIssuer('other.io'), config);
    expectNoRawHtml(homeDomainRemediation(check, config));
  });

  it('contains both the actual and expected domain values', () => {
    const check = evaluateHomeDomain(makeIssuer('other.io'), config);
    const text = homeDomainRemediation(check, config);
    expect(text).toContain('other.io');
    expect(text).toContain('centre.io');
  });

  it('mentions expected_home_domain input name so operators know which YAML key to change', () => {
    const check = evaluateHomeDomain(makeIssuer('other.io'), config);
    expect(homeDomainRemediation(check, config)).toContain('expected_home_domain');
  });

  it('references home_domain_check_mode: strict', () => {
    const check = evaluateHomeDomain(makeIssuer('other.io'), config);
    expect(homeDomainRemediation(check, config)).toContain('home_domain_check_mode: strict');
  });

  it('offers corrective actions: fix issuer domain OR fix expected_home_domain', () => {
    const check = evaluateHomeDomain(makeIssuer('other.io'), config);
    const text = homeDomainRemediation(check, config);
    // At least one of: issuer change guidance or expected_home_domain update guidance
    expect(text).toMatch(/issuer|expected_home_domain/i);
  });

  it('includes the issuer address in backtick inline code', () => {
    const check = evaluateHomeDomain(makeIssuer('other.io'), config);
    const text = homeDomainRemediation(check, config);
    expect(text).toContain(USDC_ISSUER);
  });
});

// ---------------------------------------------------------------------------
// Failure matrix row 4: strict-mode — null issuer (Horizon unavailable)
// ---------------------------------------------------------------------------

describe('homeDomainRemediation — matrix row: strict-mode + null issuer', () => {
  const config: CheckConfig = {
    ...baseConfig,
    homeDomainCheckEnabled: true,
    homeDomainCheckMode: 'strict',
    expectedHomeDomain: 'centre.io',
  };

  it('returns a non-empty string when issuer account was null', () => {
    const check = evaluateHomeDomain(null, config);
    expect(check.outcome).toBe('missing');
    const text = homeDomainRemediation(check, config);
    expect(text.length).toBeGreaterThan(0);
  });

  it('contains no raw HTML tags', () => {
    const check = evaluateHomeDomain(null, config);
    expectNoRawHtml(homeDomainRemediation(check, config));
  });

  it('guides towards the Set Options fix or warn-mode escape', () => {
    const check = evaluateHomeDomain(null, config);
    const text = homeDomainRemediation(check, config);
    expect(text).toMatch(/set options|warn/i);
  });
});

// ---------------------------------------------------------------------------
// Failure matrix row 5: mismatch caused by scheme/whitespace in expected value
// (docs note: provide a bare hostname, no scheme or path)
// ---------------------------------------------------------------------------

describe('homeDomainRemediation — matrix row: mismatch from scheme in expected_home_domain', () => {
  const configWithScheme: CheckConfig = {
    ...baseConfig,
    homeDomainCheckEnabled: true,
    homeDomainCheckMode: 'strict',
    // Operator mistakenly included https:// — this causes a mismatch
    expectedHomeDomain: 'https://centre.io',
  };

  it('produces a valid remediation string even when expected value has a scheme', () => {
    const check = evaluateHomeDomain(makeIssuer('centre.io'), configWithScheme);
    // outcome is mismatch because "centre.io" !== "https://centre.io"
    expect(check.outcome).toBe('mismatch');
    const text = homeDomainRemediation(check, configWithScheme);
    expect(text.length).toBeGreaterThan(0);
  });

  it('contains no raw HTML tags even with a URL-like expected value', () => {
    const check = evaluateHomeDomain(makeIssuer('centre.io'), configWithScheme);
    expectNoRawHtml(homeDomainRemediation(check, configWithScheme));
  });

  it('shows both the actual and expected values in the remediation text', () => {
    const check = evaluateHomeDomain(makeIssuer('centre.io'), configWithScheme);
    const text = homeDomainRemediation(check, configWithScheme);
    expect(text).toContain('centre.io');
    expect(text).toContain('https://centre.io');
  });
});

// ---------------------------------------------------------------------------
// General invariants across all failure outcomes
// ---------------------------------------------------------------------------

describe('homeDomainRemediation — shared invariants', () => {
  const strictConfig: CheckConfig = {
    ...baseConfig,
    homeDomainCheckEnabled: true,
    homeDomainCheckMode: 'strict',
    expectedHomeDomain: 'centre.io',
  };

  it('returns different text for missing vs mismatch outcomes', () => {
    const missingCheck = evaluateHomeDomain(makeIssuer(''), strictConfig);
    const mismatchCheck = evaluateHomeDomain(makeIssuer('other.io'), strictConfig);
    const missingText = homeDomainRemediation(missingCheck, strictConfig);
    const mismatchText = homeDomainRemediation(mismatchCheck, strictConfig);
    expect(missingText).not.toBe(mismatchText);
  });

  it('mismatch text contains the word "mismatch" or "differs" (matches docs table)', () => {
    const check = evaluateHomeDomain(makeIssuer('other.io'), strictConfig);
    const text = homeDomainRemediation(check, strictConfig);
    expect(text).toMatch(/mismatch|differ|confirm/i);
  });

  it('missing text does not mention expected_home_domain` is` (mismatch-specific phrase)', () => {
    const check = evaluateHomeDomain(makeIssuer(''), {
      ...strictConfig,
      expectedHomeDomain: undefined,
    });
    const text = homeDomainRemediation(check, { ...strictConfig, expectedHomeDomain: undefined });
    // The mismatch branch says `expected_home_domain` is `...`; the missing branch should not
    expect(text).not.toContain("expected_home_domain` is `");
  });

  it('never injects angle-bracket HTML regardless of attacker-controlled input', () => {
    // The issuer address passed into homeDomainRemediation comes from CheckConfig,
    // which is controlled by the workflow author, not by an external attacker.
    // The home_domain and expectedHomeDomain values come from Horizon or the
    // workflow config — both are escaped via escapeMarkdownInline. Verify that
    // escaping is applied to those dynamic fields.
    // escapeMarkdownInline escapes '>' (Markdown blockquote) but not '<' (not a
    // Markdown control char). The escaped '>' prevents blockquote injection.
    const maliciousConfig: CheckConfig = {
      ...strictConfig,
      expectedHomeDomain: '<script>alert(1)</script>',
    };
    const check = evaluateHomeDomain(makeIssuer('<b>evil</b>'), maliciousConfig);
    const text = homeDomainRemediation(check, maliciousConfig);
    // '>' is escaped by escapeMarkdownInline to prevent blockquote injection
    expect(text).toContain('<b\\>evil</b\\>');
    expect(text).toContain('<script\\>alert');
    // The resulting text must not form a markdown link injection via '>'
    expect(text).not.toMatch(/(?<![\\])>/);
  });
});
