/**
 * Integration tests for the SARIF upload path.
 *
 * Issue #557 — Add integration test covering SARIF upload path when
 * `sarif_enabled` is true.
 *
 * These tests exercise `src/sarif.ts` end-to-end:
 *   - SARIF document structure and schema compliance
 *   - All-pass and mixed-failure outcomes
 *   - Clawback / auth_required fixture combinations
 *   - The uploadSarifReport integration path (mock upload function)
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  buildSarifDocument,
  serialiseSarif,
  uploadSarifReport,
  SARIF_SCHEMA,
  SARIF_VERSION,
  TOOL_NAME,
  TrustBridgeCheckOutcome,
  SarifDocument,
  SarifUploadFn,
  HOME_DOMAIN_RULE_ID,
  HOME_DOMAIN_HELP_URI,
} from '../src/sarif';
import {
  ANNOTATION_SCHEMA_KEYWORDS,
  SARIF_SCHEMA_FILE,
  SUPPORTED_SCHEMA_KEYWORDS,
  loadSarifJsonSchema,
} from '../src/sarifSchema';
import {
  ValidationResult,
  circuitOpenFailureResult,
  rateBudgetExhaustedResult,
} from '../src/checks';

const TEST_ADDRESS = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const PRIMARY_HORIZON = 'https://horizon.stellar.org';

function makeOutcome(overrides: Partial<TrustBridgeCheckOutcome> = {}): TrustBridgeCheckOutcome {
  return {
    horizonUrl: PRIMARY_HORIZON,
    stellarAddress: TEST_ADDRESS,
    accountFunded: true,
    trustlineExists: true,
    xlmReserveMet: true,
    assetCode: 'USDC',
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// buildSarifDocument — document structure
// ---------------------------------------------------------------------------
describe('buildSarifDocument', () => {
  it('returns a valid SARIF 2.1.0 document skeleton', () => {
    const doc = buildSarifDocument(makeOutcome());

    expect(doc.$schema).toBe(SARIF_SCHEMA);
    expect(doc.version).toBe(SARIF_VERSION);
    expect(doc.runs).toHaveLength(1);
  });

  it('names the driver correctly', () => {
    const doc = buildSarifDocument(makeOutcome());
    const { driver } = doc.runs[0].tool;

    expect(driver.name).toBe(TOOL_NAME);
    expect(driver.informationUri).toContain('trustbridge-action');
    expect(typeof driver.version).toBe('string');
  });

  it('emits exactly three rules (TB001, TB002, TB003)', () => {
    const doc = buildSarifDocument(makeOutcome());
    const ruleIds = doc.runs[0].tool.driver.rules.map((r) => r.id);

    expect(ruleIds).toEqual(['TB001', 'TB002', 'TB003']);
  });

  it('emits three results — one per check', () => {
    const doc = buildSarifDocument(makeOutcome());
    expect(doc.runs[0].results).toHaveLength(3);
  });
});

// ---------------------------------------------------------------------------
// All-pass outcome
// ---------------------------------------------------------------------------
describe('buildSarifDocument: all checks pass', () => {
  let doc: SarifDocument;

  beforeEach(() => {
    doc = buildSarifDocument(makeOutcome());
  });

  it('sets all result levels to "none" when all checks pass', () => {
    const levels = doc.runs[0].results.map((r) => r.level);
    expect(levels).toEqual(['none', 'none', 'none']);
  });

  it('maps rule IDs to the correct checks', () => {
    const results = doc.runs[0].results;
    expect(results[0].ruleId).toBe('TB001');
    expect(results[1].ruleId).toBe('TB002');
    expect(results[2].ruleId).toBe('TB003');
  });

  it('includes the stellar address in TB001 message when account is funded', () => {
    const tb001 = doc.runs[0].results.find((r) => r.ruleId === 'TB001');
    expect(tb001?.message.text).toContain(TEST_ADDRESS);
    expect(tb001?.message.text).toContain('funded');
  });
});

// ---------------------------------------------------------------------------
// Failure outcomes — individual gates
// ---------------------------------------------------------------------------
describe('buildSarifDocument: account not funded', () => {
  it('sets TB001 level to "error" when accountFunded=false', () => {
    const doc = buildSarifDocument(makeOutcome({ accountFunded: false }));
    const tb001 = doc.runs[0].results.find((r) => r.ruleId === 'TB001');
    expect(tb001?.level).toBe('error');
    expect(tb001?.message.text).toContain('not found');
  });

  it('keeps TB002 and TB003 at "none" when only the account gate fails', () => {
    const doc = buildSarifDocument(
      makeOutcome({ accountFunded: false, trustlineExists: true, xlmReserveMet: true }),
    );
    const levels = doc.runs[0].results.reduce<Record<string, string>>((acc, r) => {
      acc[r.ruleId] = r.level;
      return acc;
    }, {});
    expect(levels['TB001']).toBe('error');
    expect(levels['TB002']).toBe('none');
    expect(levels['TB003']).toBe('none');
  });
});

describe('buildSarifDocument: trustline missing', () => {
  it('sets TB002 level to "error" when trustlineExists=false', () => {
    const doc = buildSarifDocument(makeOutcome({ trustlineExists: false }));
    const tb002 = doc.runs[0].results.find((r) => r.ruleId === 'TB002');
    expect(tb002?.level).toBe('error');
    expect(tb002?.message.text).toContain('missing');
  });

  it('includes the assetCode in the TB002 message', () => {
    const doc = buildSarifDocument(makeOutcome({ trustlineExists: false, assetCode: 'EURC' }));
    const tb002 = doc.runs[0].results.find((r) => r.ruleId === 'TB002');
    expect(tb002?.message.text).toContain('EURC');
  });
});

describe('buildSarifDocument: XLM reserve not met', () => {
  it('sets TB003 level to "error" when xlmReserveMet=false', () => {
    const doc = buildSarifDocument(makeOutcome({ xlmReserveMet: false }));
    const tb003 = doc.runs[0].results.find((r) => r.ruleId === 'TB003');
    expect(tb003?.level).toBe('error');
    expect(tb003?.message.text).toContain('below');
  });
});

describe('buildSarifDocument: all checks fail', () => {
  it('sets all result levels to "error" when every check fails', () => {
    const doc = buildSarifDocument(
      makeOutcome({ accountFunded: false, trustlineExists: false, xlmReserveMet: false }),
    );
    const levels = doc.runs[0].results.map((r) => r.level);
    expect(levels).toEqual(['error', 'error', 'error']);
  });
});

// ---------------------------------------------------------------------------
// serialiseSarif
// ---------------------------------------------------------------------------
describe('serialiseSarif', () => {
  it('produces valid JSON', () => {
    const doc = buildSarifDocument(makeOutcome());
    const json = serialiseSarif(doc);
    expect(() => JSON.parse(json)).not.toThrow();
  });

  it('round-trips through JSON.parse without data loss', () => {
    const doc = buildSarifDocument(makeOutcome({ accountFunded: false }));
    const json = serialiseSarif(doc);
    const parsed = JSON.parse(json) as SarifDocument;
    expect(parsed.version).toBe(SARIF_VERSION);
    expect(parsed.runs[0].results[0].level).toBe('error');
  });

  it('includes the schema URL in the serialised output', () => {
    const json = serialiseSarif(buildSarifDocument(makeOutcome()));
    expect(json).toContain(SARIF_SCHEMA);
  });
});

// ---------------------------------------------------------------------------
// uploadSarifReport integration path (sarif_enabled=true)
// ---------------------------------------------------------------------------
describe('uploadSarifReport: integration with mock upload function', () => {
  it('calls the upload function once with the serialised SARIF JSON', async () => {
    const uploadFn: SarifUploadFn = jest.fn().mockResolvedValueOnce(undefined);

    await uploadSarifReport(makeOutcome(), uploadFn);

    expect(uploadFn).toHaveBeenCalledTimes(1);
    const [sarifJson] = (uploadFn as jest.Mock).mock.calls[0] as [string];
    const doc = JSON.parse(sarifJson) as SarifDocument;
    expect(doc.version).toBe(SARIF_VERSION);
  });

  it('passes the horizonUrl as the second argument to uploadFn', async () => {
    const uploadFn: SarifUploadFn = jest.fn().mockResolvedValueOnce(undefined);

    await uploadSarifReport(makeOutcome({ horizonUrl: 'https://horizon-testnet.stellar.org' }), uploadFn);

    const [, horizonUrl] = (uploadFn as jest.Mock).mock.calls[0] as [string, string];
    expect(horizonUrl).toBe('https://horizon-testnet.stellar.org');
  });

  it('re-throws upload function errors so callers can emit a warning', async () => {
    const uploadFn: SarifUploadFn = jest.fn().mockRejectedValueOnce(new Error('upload failed'));

    await expect(uploadSarifReport(makeOutcome(), uploadFn)).rejects.toThrow('upload failed');
  });

  it('uploads a document with error-level results when checks fail', async () => {
    const uploadFn: SarifUploadFn = jest.fn().mockResolvedValueOnce(undefined);
    const outcome = makeOutcome({ accountFunded: false, trustlineExists: false });

    await uploadSarifReport(outcome, uploadFn);

    const [sarifJson] = (uploadFn as jest.Mock).mock.calls[0] as [string];
    const doc = JSON.parse(sarifJson) as SarifDocument;
    const errorResults = doc.runs[0].results.filter((r) => r.level === 'error');
    expect(errorResults).toHaveLength(2); // TB001 + TB002
  });

  it('uploads a clean document (all "none" levels) when every check passes', async () => {
    const uploadFn: SarifUploadFn = jest.fn().mockResolvedValueOnce(undefined);

    await uploadSarifReport(makeOutcome(), uploadFn);

    const [sarifJson] = (uploadFn as jest.Mock).mock.calls[0] as [string];
    const doc = JSON.parse(sarifJson) as SarifDocument;
    const errorResults = doc.runs[0].results.filter((r) => r.level === 'error');
    expect(errorResults).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Regression: custom asset codes and testnet horizon
// ---------------------------------------------------------------------------
describe('buildSarifDocument: custom asset and testnet horizon', () => {
  it('uses the provided assetCode in TB002 rule description', () => {
    const doc = buildSarifDocument(
      makeOutcome({ assetCode: 'EURC', horizonUrl: 'https://horizon-testnet.stellar.org' }),
    );
    const tb002Rule = doc.runs[0].tool.driver.rules.find((r) => r.id === 'TB002');
    expect(tb002Rule?.shortDescription.text).toContain('EURC');
  });
});

// ---------------------------------------------------------------------------
// Issue #708 — SEP-0001 home domain rule (TB004)
// ---------------------------------------------------------------------------

describe('buildSarifDocument: home domain fixture (Issue #708)', () => {
  const mismatchFixture = makeOutcome({
    homeDomain: {
      outcome: 'mismatch',
      mode: 'strict',
      actualHomeDomain: 'evil.example',
      expectedHomeDomain: 'centre.io',
    },
  });

  it('adds a stable TB004 rule with markdown help when the check ran', () => {
    const doc = buildSarifDocument(mismatchFixture);
    const rules = doc.runs[0].tool.driver.rules;
    expect(rules.map((r) => r.id)).toEqual(['TB001', 'TB002', 'TB003', HOME_DOMAIN_RULE_ID]);
    const rule = rules[3];
    expect(rule.id).toBe('TB004');
    expect(rule.name).toBe('HomeDomainAligned');
    expect(rule.helpUri).toBe(HOME_DOMAIN_HELP_URI);
    expect(rule.help?.markdown).toContain('HOME_DOMAIN_MISMATCH');
  });

  it('emits an error-level result for a strict mismatch', () => {
    const result = buildSarifDocument(mismatchFixture).runs[0].results.find(
      (r) => r.ruleId === HOME_DOMAIN_RULE_ID,
    );
    expect(result?.level).toBe('error');
    expect(result?.message.text).toContain('evil.example');
    expect(result?.message.text).toContain('centre.io');
  });

  it('emits a warning-level result for a warn-mode missing domain', () => {
    const doc = buildSarifDocument(makeOutcome({ homeDomain: { outcome: 'missing', mode: 'warn' } }));
    const result = doc.runs[0].results.find((r) => r.ruleId === HOME_DOMAIN_RULE_ID);
    expect(result?.level).toBe('warning');
    expect(result?.message.text).toContain('no home_domain');
  });

  it('omits TB004 for a skipped outcome', () => {
    const doc = buildSarifDocument(makeOutcome({ homeDomain: { outcome: 'skipped', mode: 'strict' } }));
    expect(doc.runs[0].tool.driver.rules).toHaveLength(3);
    expect(doc.runs[0].results).toHaveLength(3);
  });

  it('round-trips the home domain rule through serialiseSarif', () => {
    const parsed = JSON.parse(serialiseSarif(buildSarifDocument(mismatchFixture))) as SarifDocument;
    expect(parsed.runs[0].results.some((r) => r.ruleId === HOME_DOMAIN_RULE_ID)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Issue #1049 — validateAgainstJsonSchema error cap
// ---------------------------------------------------------------------------
import {
  validateAgainstJsonSchema,
  MAX_SARIF_SCHEMA_ERRORS,
  SARIF_SCHEMA_TRUNCATION_MARKER,
  type JsonSchema,
} from '../src/sarifSchema';

describe('validateAgainstJsonSchema error cap (Issue #1049)', () => {
  const stringArray: JsonSchema = { type: 'array', items: { type: 'string' } };
  const badItems = (n: number): number[] => Array.from({ length: n }, (_, i) => i);

  it('happy path: a valid document yields no errors', () => {
    expect(validateAgainstJsonSchema(['a', 'b'], stringArray)).toEqual([]);
  });

  it('returns every error, without a marker, below the cap', () => {
    const errors = validateAgainstJsonSchema(badItems(MAX_SARIF_SCHEMA_ERRORS - 1), stringArray);
    expect(errors).toHaveLength(MAX_SARIF_SCHEMA_ERRORS - 1);
    expect(errors).not.toContain(SARIF_SCHEMA_TRUNCATION_MARKER);
  });

  it('returns exactly the cap without a marker when there are exactly cap errors', () => {
    const errors = validateAgainstJsonSchema(badItems(MAX_SARIF_SCHEMA_ERRORS), stringArray);
    expect(errors).toHaveLength(MAX_SARIF_SCHEMA_ERRORS);
    expect(errors).not.toContain(SARIF_SCHEMA_TRUNCATION_MARKER);
    expect(errors[0]).toContain('$[0]');
  });

  it('truncates one-over-cap and far-over-cap documents to the cap with a trailing marker', () => {
    for (const n of [MAX_SARIF_SCHEMA_ERRORS + 1, MAX_SARIF_SCHEMA_ERRORS * 20]) {
      const errors = validateAgainstJsonSchema(badItems(n), stringArray);
      expect(errors).toHaveLength(MAX_SARIF_SCHEMA_ERRORS);
      expect(errors[errors.length - 1]).toBe(SARIF_SCHEMA_TRUNCATION_MARKER);
      expect(SARIF_SCHEMA_TRUNCATION_MARKER).toContain(String(MAX_SARIF_SCHEMA_ERRORS));
    }
  });

  it('handles deeply nested invalid values without a stack overflow', () => {
    const depth = 300;
    let schema: JsonSchema = { type: 'string' };
    let value: unknown = 1;
    for (let i = 0; i < depth; i++) {
      schema = { type: 'object', properties: { n: schema } };
      value = { n: value };
    }
    let errors: string[] = [];
    expect(() => {
      errors = validateAgainstJsonSchema(value, schema);
    }).not.toThrow();
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('.n.n.n');
  });

  it('caps errors spread across deeply nested arrays', () => {
    const schema: JsonSchema = { type: 'array', items: stringArray };
    const errors = validateAgainstJsonSchema(Array.from({ length: 30 }, () => badItems(30)), schema);
    expect(errors).toHaveLength(MAX_SARIF_SCHEMA_ERRORS);
    expect(errors[errors.length - 1]).toBe(SARIF_SCHEMA_TRUNCATION_MARKER);
  });
});

describe('validateAgainstJsonSchema schema keywords', () => {
  const validate = (value: unknown, schema: JsonSchema): string[] =>
    validateAgainstJsonSchema(value, schema);

  it('loads and caches the vendored SARIF schema, whose keywords are all supported or annotations', () => {
    const schema = loadSarifJsonSchema();
    expect(loadSarifJsonSchema()).toBe(schema);
    expect(fs.existsSync(path.join(__dirname, '..', 'schemas', SARIF_SCHEMA_FILE))).toBe(true);

    const keywords = new Set<string>();
    const visitSchema = (node: unknown): void => {
      if (node === null || typeof node !== 'object' || Array.isArray(node)) return;
      const current = node as Record<string, unknown>;
      Object.keys(current).forEach((keyword) => keywords.add(keyword));
      for (const container of ['definitions', 'properties']) {
        const children = current[container];
        if (children !== null && typeof children === 'object' && !Array.isArray(children)) {
          Object.values(children).forEach(visitSchema);
        }
      }
      if (current.items !== null && typeof current.items === 'object') {
        if (Array.isArray(current.items)) current.items.forEach(visitSchema);
        else visitSchema(current.items);
      }
      if (current.additionalProperties !== null && typeof current.additionalProperties === 'object') {
        visitSchema(current.additionalProperties);
      }
      for (const combinator of ['anyOf', 'oneOf']) {
        const branches = current[combinator];
        if (Array.isArray(branches)) branches.forEach(visitSchema);
      }
    };
    visitSchema(schema);
    for (const keyword of keywords) {
      expect([...SUPPORTED_SCHEMA_KEYWORDS, ...ANNOTATION_SCHEMA_KEYWORDS]).toContain(keyword);
    }
  });

  it('accepts a generated SARIF document and reports required-property failures', () => {
    const schema = loadSarifJsonSchema();
    expect(validate(buildSarifDocument(makeOutcome()), schema)).toEqual([]);
    expect(validate({}, schema)).toEqual(
      expect.arrayContaining([
        '$: missing required property "version"',
        '$: missing required property "runs"',
      ]),
    );
  });

  it('checks scalar types, unions, enums, numeric bounds, patterns, and formats', () => {
    const schema: JsonSchema = {
      type: ['object', 'null'],
      properties: {
        name: { type: 'string', pattern: '^[A-Z]+$', enum: ['OK', 'PASS'] },
        count: { type: 'integer', minimum: 1, maximum: 3 },
        ratio: { type: 'number', minimum: 0, maximum: 1 },
        active: { type: 'boolean' },
        endpoint: { type: 'string', format: 'uri' },
        created: { type: 'string', format: 'date-time' },
        note: { type: 'string', format: 'unknown-format' },
      },
    };
    const valid = {
      name: 'OK',
      count: 2,
      ratio: 0.5,
      active: false,
      endpoint: 'https://example.com',
      created: '2024-01-02T03:04:05Z',
      note: 'unrestricted',
    };
    expect(validate(valid, schema)).toEqual([]);
    expect(validate(null, schema)).toEqual([]);

    const errors = validate(
      {
        name: 'bad',
        count: 0,
        ratio: 2,
        active: 'false',
        endpoint: 'not a uri',
        created: 'not a date',
      },
      schema,
    );
    expect(errors).toEqual(
      expect.arrayContaining([
        '$.name: must be one of "OK", "PASS"',
        '$.name: must match pattern ^[A-Z]+$',
        '$.count: must be >= 1',
        '$.ratio: must be <= 1',
        '$.active: must be of type boolean',
        '$.endpoint: must be a valid uri',
        '$.created: must be a valid date-time',
      ]),
    );
    expect(validate(4, { type: ['string', 'null'] })).toContain(
      '$: must be of type string | null',
    );
    expect(validate(1, { type: 'unsupported' })).toContain(
      '$: must be of type unsupported',
    );
    expect(validate(Infinity, { type: 'number' })).toContain('$: must be of type number');
    expect(validate({ b: 2, a: 1 }, { enum: [{ a: 1, b: 2 }] })).toEqual([]);
    expect(
      validate([{ b: 2, a: 1 }, { a: 1, b: 2 }], {
        type: 'array',
        uniqueItems: true,
      }),
    ).toContain('$[1]: duplicate item (uniqueItems)');
  });

  it('validates nested arrays, tuples, minimum length, and unique items', () => {
    const schema: JsonSchema = {
      type: 'array',
      minItems: 2,
      uniqueItems: true,
      items: {
        type: 'array',
        items: [{ type: 'string' }, { type: 'integer' }],
      },
    };
    expect(validate([['a', 1], ['b', 2]], schema)).toEqual([]);
    const errors = validate([['a', 'wrong'], ['a', 'wrong']], schema);
    expect(errors).toEqual(
      expect.arrayContaining([
        '$[0][1]: must be of type integer',
        '$[1]: duplicate item (uniqueItems)',
      ]),
    );
    expect(validate([], schema)).toContain('$: must contain at least 2 item(s)');
    expect(validate(['bad'], { type: 'array', items: { type: 'string' } })).toEqual([]);
    expect(validate([1], { type: 'array', items: { type: 'string' } })).toContain(
      '$[0]: must be of type string',
    );
  });

  it('checks required and declared properties, plus false or schema-valued additionalProperties', () => {
    const schema: JsonSchema = {
      type: 'object',
      required: ['known', 'missing'],
      properties: { known: { type: 'string' } },
      additionalProperties: { type: 'integer' },
    };
    expect(validate({ known: 'ok', extra: 1 }, schema)).toEqual(
      ['$: missing required property "missing"'],
    );
    expect(validate({ known: 1, extra: 'bad' }, schema)).toEqual(
      expect.arrayContaining([
        '$.known: must be of type string',
        '$.extra: must be of type integer',
        '$: missing required property "missing"',
      ]),
    );
    expect(validate({ known: 'ok', extra: true }, { additionalProperties: false })).toContain(
      '$: unexpected property "extra"',
    );
    expect(validate({ arbitrary: 1 }, { additionalProperties: true })).toEqual([]);
    expect(
      validate({ 'not-a-key': 'bad' }, { additionalProperties: { type: 'number' } }),
    ).toContain('$["not-a-key"]: must be of type number');
  });

  it('resolves local references, escaping pointer segments and ignoring ref siblings', () => {
    const schema: JsonSchema = {
      definitions: {
        'name/value~': { type: 'string' },
      },
      properties: {
        name: { $ref: '#/definitions/name~1value~0', type: 'number' },
      },
    };
    expect(validate({ name: 'ok' }, schema)).toEqual([]);
    expect(validate({ name: 1 }, schema)).toContain('$.name: must be of type string');
    expect(validate(1, { $ref: '#/missing' })).toContain(
      '$: unresolvable schema reference "#/missing"',
    );
    expect(validate(1, { $ref: 'external.json#/schema' })).toContain(
      '$: unresolvable schema reference "external.json#/schema"',
    );
    expect(
      validate(1, {
        definitions: { scalar: 'not a schema object' },
        $ref: '#/definitions/scalar/deeper',
      }),
    ).toContain('$: unresolvable schema reference "#/definitions/scalar/deeper"');
  });

  it('evaluates anyOf and oneOf without leaking errors from rejected branches', () => {
    expect(validate('ok', { anyOf: [{ type: 'number' }, { type: 'string' }] })).toEqual([]);
    expect(validate(true, { anyOf: [{ type: 'number' }, { type: 'string' }] })).toContain(
      '$: must match at least one schema in anyOf',
    );
    expect(validate('ok', { oneOf: [{ type: 'number' }, { type: 'string' }] })).toEqual([]);
    expect(validate(true, { oneOf: [{ type: 'number' }, { type: 'string' }] })).toContain(
      '$: must match exactly one schema in oneOf (matched 0)',
    );
    expect(validate(1, { oneOf: [{ type: 'number' }, { minimum: 0 }] })).toContain(
      '$: must match exactly one schema in oneOf (matched 2)',
    );
  });
});
