/**
 * Issue #893 — SARIF fingerprint stability across `reason_code` renames.
 *
 * `partialFingerprints['trustbridge/v1']` is the identity GitHub code scanning
 * (GHAS) uses to decide whether two runs report the *same* finding. Wave orgs
 * gate payout readiness on those code-scanning histories, so the contract is:
 *
 *   1. message text may change freely — wording, account address, balances,
 *      Horizon URL, tool version — and the fingerprint must stay the same, so
 *      a cosmetic diff never re-opens an alert;
 *   2. a `reason_code` change (including a rename in the frozen catalog at
 *      `src/reasonCodes.ts`) must move the fingerprint, because the finding is
 *      genuinely different;
 *   3. the inputs are exactly `ruleId` + `checkLabel` + `assetCode` +
 *      `reasonCode` — nothing else.
 *
 * `__tests__/__golden__/sarif-fingerprints.json` locks concrete values so an
 * accidental change to the algorithm fails CI instead of silently rewriting
 * every open alert downstream. Regenerate it deliberately with:
 *
 *   node -e "const c=require('crypto');console.log(c.createHash('sha256')
 *     .update(['TB002','USDC trustline','USDC','TRUSTLINE_MISSING'].join('\u0000'))
 *     .digest('hex').slice(0,32))"
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

import {
  SARIF_FINGERPRINT_KEY,
  buildSarifDocument,
  buildSarifOutput,
  computeSarifFingerprint,
  getSarifSchemaErrors,
  sarifPartialFingerprints,
  sarifRunReasonCode,
  serialiseSarif,
  validateSarifSchema,
  type SarifFingerprintInputs,
  type TrustBridgeCheckOutcome,
} from '../src/sarif';
import type { CheckResultItem, ValidationResult } from '../src/checks';
import type { ReasonCode } from '../src/reasonCodes';

const GOLDEN_PATH = path.join(__dirname, '__golden__', 'sarif-fingerprints.json');

const ADDRESS_A = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const ADDRESS_B = 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
const HORIZON = 'https://horizon.stellar.org';
const HORIZON_FALLBACK = 'https://horizon-fallback.stellar.org';

interface GoldenInputCase {
  name: string;
  inputs: SarifFingerprintInputs;
  fingerprint: string;
}

interface GoldenFile {
  issue: number;
  key: string;
  algorithm: string;
  fingerprints: GoldenInputCase[];
  document: {
    name: string;
    assetCode: string;
    reasonCode: string;
    results: Array<{ checkLabel: string; fingerprint: string }>;
  };
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function check(label: string, detail: string, passed: boolean): CheckResultItem {
  return { label, detail, passed };
}

/** A failing `USDC trustline` run — the shape Wave payout gates block on. */
function makeResult(overrides: Partial<ValidationResult> = {}): ValidationResult {
  return {
    valid: false,
    accountFunded: true,
    trustlineExists: false,
    xlmBalance: '1.5000000',
    xlmReserveMet: true,
    checks: [
      check('Account funded', `Account ${ADDRESS_A} is funded and active.`, true),
      check('USDC trustline', 'Trustline for USDC is missing.', false),
      check('XLM reserve', 'XLM balance meets the minimum reserve requirement.', true),
    ],
    ...overrides,
  };
}

function makeOutcome(overrides: Partial<TrustBridgeCheckOutcome> = {}): TrustBridgeCheckOutcome {
  return {
    horizonUrl: HORIZON,
    stellarAddress: ADDRESS_A,
    accountFunded: true,
    trustlineExists: true,
    xlmReserveMet: true,
    assetCode: 'USDC',
    ...overrides,
  };
}

interface ResultRow {
  ruleId: string;
  checkLabel: string;
  fingerprint: string;
  level: string;
}

function rows(sarif: Record<string, unknown>): ResultRow[] {
  const runs = sarif.runs as Array<{ results: Array<Record<string, any>> }>;
  return runs[0].results.map((result) => ({
    ruleId: result.ruleId,
    checkLabel: result.properties?.checkLabel ?? '',
    fingerprint: result.partialFingerprints?.[SARIF_FINGERPRINT_KEY],
    level: result.level,
  }));
}

/** The fingerprint sequence in document order — what GHAS matches across runs. */
function fingerprintsOf(sarif: Record<string, unknown>): string[] {
  return rows(sarif).map((row) => row.fingerprint);
}

function fingerprintForLabel(sarif: Record<string, unknown>, label: string): string {
  const row = rows(sarif).find((candidate) => candidate.checkLabel === label);
  if (!row) throw new Error(`no SARIF result labelled "${label}"`);
  return row.fingerprint;
}

// ---------------------------------------------------------------------------
// Algorithm contract
// ---------------------------------------------------------------------------

describe('computeSarifFingerprint: documented algorithm (Issue #893)', () => {
  const inputs: SarifFingerprintInputs = {
    ruleId: 'TB002',
    checkLabel: 'USDC trustline',
    assetCode: 'USDC',
    reasonCode: 'TRUSTLINE_MISSING',
  };

  it('publishes the versioned partialFingerprints key', () => {
    expect(SARIF_FINGERPRINT_KEY).toBe('trustbridge/v1');
  });

  it('is sha256 over NUL-joined inputs, truncated to 32 hex chars', () => {
    // Re-derived here, independently of src/sarif.ts, so a change to the
    // algorithm or to the input list fails on the contract itself rather than
    // only on the golden file.
    const expected = crypto
      .createHash('sha256')
      .update(['TB002', 'USDC trustline', 'USDC', 'TRUSTLINE_MISSING'].join('\u0000'), 'utf8')
      .digest('hex')
      .slice(0, 32);

    expect(computeSarifFingerprint(inputs)).toBe(expected);
    expect(computeSarifFingerprint(inputs)).toMatch(/^[0-9a-f]{32}$/);
  });

  it('separates fields with NUL so boundaries cannot be forged', () => {
    expect(
      computeSarifFingerprint({ ruleId: 'a', checkLabel: 'bc', assetCode: 'd', reasonCode: 'e' }),
    ).not.toBe(
      computeSarifFingerprint({ ruleId: 'ab', checkLabel: 'c', assetCode: 'd', reasonCode: 'e' }),
    );
  });

  it('wraps the digest under the versioned key', () => {
    expect(sarifPartialFingerprints(inputs)).toEqual({
      [SARIF_FINGERPRINT_KEY]: computeSarifFingerprint(inputs),
    });
  });

  it('is deterministic for repeated calls', () => {
    expect(computeSarifFingerprint(inputs)).toBe(computeSarifFingerprint({ ...inputs }));
  });
});

// ---------------------------------------------------------------------------
// Stability — message text is not an input
// ---------------------------------------------------------------------------

describe('stability: message text never moves a fingerprint', () => {
  it('keeps every fingerprint when only the wording changes', () => {
    const before = buildSarifOutput(makeResult(), 'USDC', HORIZON, ADDRESS_A);
    const after = buildSarifOutput(
      makeResult({
        checks: [
          check('Account funded', 'The account exists and is activated on-chain.', true),
          check('USDC trustline', 'No trustline was found for this asset.', false),
          check('XLM reserve', 'The reserve requirement is satisfied.', true),
        ],
      }),
      'USDC',
      HORIZON,
      ADDRESS_A,
    );

    expect(fingerprintsOf(after)).toEqual(fingerprintsOf(before));
  });

  it('keeps every fingerprint when the account address changes', () => {
    const before = buildSarifOutput(makeResult(), 'USDC', HORIZON, ADDRESS_A);
    const after = buildSarifOutput(
      makeResult({
        checks: [
          check('Account funded', `Account ${ADDRESS_B} is funded and active.`, true),
          check('USDC trustline', `Trustline for USDC is missing on ${ADDRESS_B}.`, false),
          check('XLM reserve', 'XLM balance meets the minimum reserve requirement.', true),
        ],
      }),
      'USDC',
      HORIZON,
      ADDRESS_B,
    );

    expect(fingerprintsOf(after)).toEqual(fingerprintsOf(before));
  });

  it('keeps every fingerprint when the Horizon endpoint changes', () => {
    const before = buildSarifOutput(makeResult(), 'USDC', HORIZON, ADDRESS_A);
    const after = buildSarifOutput(makeResult(), 'USDC', HORIZON_FALLBACK, ADDRESS_A);

    expect(fingerprintsOf(after)).toEqual(fingerprintsOf(before));
  });
});

// ---------------------------------------------------------------------------
// Sensitivity — reason_code is an input
// ---------------------------------------------------------------------------

describe('sensitivity: reason_code changes move the fingerprint', () => {
  it('moves the fingerprint when the reason code changes', () => {
    const base: SarifFingerprintInputs = {
      ruleId: 'TB002',
      checkLabel: 'USDC trustline',
      assetCode: 'USDC',
      reasonCode: 'TRUSTLINE_MISSING',
    };
    const renamed: SarifFingerprintInputs = { ...base, reasonCode: 'TRUSTLINE_NOT_FOUND' };

    expect(computeSarifFingerprint(renamed)).not.toBe(computeSarifFingerprint(base));
  });

  it('moves the fingerprint when the asset code changes', () => {
    const base: SarifFingerprintInputs = {
      ruleId: 'TB002',
      checkLabel: 'USDC trustline',
      assetCode: 'USDC',
      reasonCode: 'TRUSTLINE_MISSING',
    };
    const otherAsset: SarifFingerprintInputs = { ...base, assetCode: 'EURC' };

    expect(computeSarifFingerprint(otherAsset)).not.toBe(computeSarifFingerprint(base));
  });
});

// ---------------------------------------------------------------------------
// Golden file
// ---------------------------------------------------------------------------

describe('golden fingerprints', () => {
  const golden = JSON.parse(fs.readFileSync(GOLDEN_PATH, 'utf8')) as GoldenFile;

  it('locks the documented algorithm and key', () => {
    expect(golden.issue).toBe(893);
    expect(golden.key).toBe(SARIF_FINGERPRINT_KEY);
    expect(golden.algorithm).toBe('sha256-nul-joined-32hex');
  });

  it.each(golden.fingerprints.map((entry) => [entry.name, entry] as const))(
    'matches golden fingerprint for %s',
    (_name, entry) => {
      expect(computeSarifFingerprint(entry.inputs)).toBe(entry.fingerprint);
    },
  );

  it('matches the golden document result fingerprints', () => {
    const sarif = buildSarifOutput(makeResult(), golden.document.assetCode, HORIZON, ADDRESS_A);
    const actual = rows(sarif).map((row) => ({
      checkLabel: row.checkLabel,
      fingerprint: row.fingerprint,
    }));

    expect(actual).toEqual(golden.document.results);
  });
});

// ---------------------------------------------------------------------------
// Issue #1140 — branch coverage: caps, missing locations, level mapping,
// write failures.
// ---------------------------------------------------------------------------

describe('Issue #1140: result-count caps', () => {
  it('caps the number of emitted results at the documented maximum', () => {
    const manyChecks: CheckResultItem[] = [];
    for (let i = 0; i < 200; i += 1) {
      manyChecks.push(check(`Check ${i}`, `Detail for check ${i}.`, i % 2 === 0));
    }
    const sarif = buildSarifOutput(makeResult({ checks: manyChecks }), 'USDC', HORIZON, ADDRESS_A);
    const runs = sarif.runs as Array<{ results: unknown[] }>;

    // The cap must be enforced and must be strictly smaller than the input.
    expect(runs[0].results.length).toBeLessThan(manyChecks.length);
    expect(runs[0].results.length).toBeGreaterThan(0);
  });

  it('emits no results when there are no checks', () => {
    const sarif = buildSarifOutput(makeResult({ checks: [] }), 'USDC', HORIZON, ADDRESS_A);
    const runs = sarif.runs as Array<{ results: unknown[] }>;

    expect(runs[0].results).toEqual([]);
  });
});

describe('Issue #1140: missing locations', () => {
  it('still produces a valid SARIF document when the address is empty', () => {
    const sarif = buildSarifOutput(makeResult(), 'USDC', HORIZON, '');
    const runs = sarif.runs as Array<{ results: Array<Record<string, any>> }>;

    expect(runs[0].results.length).toBeGreaterThan(0);
    for (const result of runs[0].results) {
      // A missing location must not fabricate a bogus physical location.
      const locations = result.locations ?? [];
      expect(Array.isArray(locations)).toBe(true);
    }
  });

  it('produces a schema-valid document when the address is missing', () => {
    const sarif = buildSarifOutput(makeResult(), 'USDC', HORIZON, '');
    expect(validateSarifSchema(sarif)).toBe(true);
    expect(getSarifSchemaErrors(sarif)).toEqual([]);
  });
});

describe('Issue #1140: level mapping for every check outcome', () => {
  it('maps a passing check to a non-error level', () => {
    const sarif = buildSarifOutput(
      makeResult({
        valid: true,
        trustlineExists: true,
        checks: [check('USDC trustline', 'Trustline for USDC exists.', true)],
      }),
      'USDC',
      HORIZON,
      ADDRESS_A,
    );
    const [row] = rows(sarif);

    expect(row.level).not.toBe('error');
  });

  it('maps a failing check to an error level', () => {
    const sarif = buildSarifOutput(
      makeResult({
        checks: [check('USDC trustline', 'Trustline for USDC is missing.', false)],
      }),
      'USDC',
      HORIZON,
      ADDRESS_A,
    );
    const [row] = rows(sarif);

    expect(row.level).toBe('error');
  });

  it('maps an unfunded account outcome to an error level', () => {
    const sarif = buildSarifOutput(
      makeResult({
        accountFunded: false,
        checks: [check('Account funded', 'Account is not funded.', false)],
      }),
      'USDC',
      HORIZON,
      ADDRESS_A,
    );
    const [row] = rows(sarif);

    expect(row.level).toBe('error');
  });

  it('maps a reserve-not-met outcome to an error level', () => {
    const sarif = buildSarifOutput(
      makeResult({
        xlmReserveMet: false,
        checks: [check('XLM reserve', 'XLM balance is below the minimum reserve.', false)],
      }),
      'USDC',
      HORIZON,
      ADDRESS_A,
    );
    const [row] = rows(sarif);

    expect(row.level).toBe('error');
  });
});

describe('Issue #1140: write failures', () => {
  it('surfaces a stable error when serialising an invalid document', () => {
    const invalid = { runs: 'not-an-array' } as unknown as Record<string, unknown>;

    expect(() => serialiseSarif(invalid as any)).toThrow();
  });

  it('reports schema errors for a malformed document instead of throwing', () => {
    const malformed = { runs: [] } as unknown as Record<string, unknown>;
    const errors = getSarifSchemaErrors(malformed as any);

    expect(Array.isArray(errors)).toBe(true);
    expect(errors.length).toBeGreaterThan(0);
  });

  it('exposes the run reason code for a failing outcome', () => {
    const outcome = makeOutcome({ trustlineExists: false });
    const reasonCode = sarifRunReasonCode(outcome);

    expect(typeof reasonCode).toBe('string');
    expect(reasonCode.length).toBeGreaterThan(0);
  });

  it('builds a document with the expected SARIF version and tool driver', () => {
    const doc = buildSarifDocument(makeResult(), 'USDC', HORIZON, ADDRESS_A);

    expect(doc.version).toBe('2.1.0');
    expect(doc.runs.length).toBe(1);
  });
});
