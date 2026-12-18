/**
 * Output JSON schema validation tests (Issue #969).
 *
 * Every structured output must be validated before any `core.setOutput` call.
 * A bad output must fail with a path-aware error and must not publish a
 * partially validated set of outputs.
 */
import * as core from '@actions/core';
import { ValidationResult } from '../src/checks';
import {
  ActionOutputSchemaError,
  toActionOutputs,
  validateActionOutput,
  validateActionOutputs,
  setValidationOutputs,
} from '../src/outputs';

jest.mock('@actions/core');

const mockSetOutput = core.setOutput as jest.MockedFunction<typeof core.setOutput>;

const validResult: ValidationResult = {
  valid: true,
  accountFunded: true,
  trustlineExists: true,
  xlmBalance: '5.0000000',
  xlmReserveMet: true,
  checks: [{ passed: true, label: 'Account funded', detail: 'Funded' }],
  reasonCode: 'SUCCESS',
};

beforeEach(() => {
  mockSetOutput.mockClear();
});

describe('output JSON schema validation (Issue #969)', () => {
  it('accepts every structured output produced by toActionOutputs', () => {
    expect(() => validateActionOutputs(toActionOutputs(validResult))).not.toThrow();
  });

  it('publishes all outputs when validation succeeds', () => {
    expect(() => setValidationOutputs(validResult)).not.toThrow();
    expect(mockSetOutput).toHaveBeenCalledWith('checks_json', expect.any(String));
    expect(mockSetOutput.mock.calls.length).toBeGreaterThan(20);
  });

  it('rejects malformed JSON before publishing any output', () => {
    const outputs = toActionOutputs(validResult);
    outputs.checks_json = '{not json';

    expect(() => validateActionOutputs(outputs)).toThrow(ActionOutputSchemaError);
    expect(() => validateActionOutputs(outputs)).toThrow(/checks_json/);
    expect(mockSetOutput).not.toHaveBeenCalled();
  });

  it('validates generated outputs before calling setOutput', () => {
    const invalidExtras = {
      assetsTrustlineStatus: [
        {
          assetCode: 'USDC',
          assetIssuer: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
          trustlineExists: true,
          balance: 123 as unknown as string,
        },
      ],
    };

    expect(() => setValidationOutputs(validResult, undefined, undefined, invalidExtras)).toThrow(
      ActionOutputSchemaError,
    );
    expect(mockSetOutput).not.toHaveBeenCalled();
  });

  it('reports the exact path of a wrong-typed nested field', () => {
    const outputs = toActionOutputs(validResult);
    outputs.checks_json = JSON.stringify([
      { label: 'Account funded', passed: 'yes', detail: 'Funded' },
    ]);

    expect(() => validateActionOutputs(outputs)).toThrow(
      /\$\.checks_json\[0\]\.passed/,
    );
    expect(() => validateActionOutputs(outputs)).toThrow(/must be boolean/);
  });

  it('reports missing required fields in array items', () => {
    validateActionOutput('assets_trustline_status', '[]');
    expect(() =>
      validateActionOutput(
        'assets_trustline_status',
        JSON.stringify([{ asset_code: 'USDC' }]),
      ),
    ).toThrow(/\$\.assets_trustline_status\[0\]\.asset_issuer/);
  });

  it('rejects a batch summary with missing required aggregate fields', () => {
    expect(() => validateActionOutput('batch_summary_json', JSON.stringify({ total: 1 }))).toThrow(
      /\$\.batch_summary_json\.passed/,
    );
  });

  it('accepts the documented empty-string sentinels', () => {
    expect(() => validateActionOutput('conflict_report', '')).not.toThrow();
    expect(() => validateActionOutput('batch_summary_json', '')).not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// Issue #1048 — formatOutputErrorPath over every STRUCTURED_OUTPUT_SCHEMAS entry
// ---------------------------------------------------------------------------
import type { ErrorObject } from 'ajv';
import { formatOutputErrorPath, STRUCTURED_OUTPUT_SCHEMAS } from '../src/outputs';

describe('formatOutputErrorPath (Issue #1048)', () => {
  const err = (e: Partial<ErrorObject>): ErrorObject =>
    ({ keyword: 'type', instancePath: '', schemaPath: '#', params: {}, ...e }) as ErrorObject;

  it('root-level errors name only the output', () => {
    expect(formatOutputErrorPath('checks_json', err({}))).toBe('$.checks_json');
  });

  it('renders nested array indices and properties from the JSON pointer', () => {
    expect(formatOutputErrorPath('checks_json', err({ instancePath: '/0/label' }))).toBe('$.checks_json[0].label');
    expect(formatOutputErrorPath('x', err({ instancePath: '/a/12/b' }))).toBe('$.x.a[12].b');
  });

  it('appends the missing / additional property for required and additionalProperties', () => {
    expect(formatOutputErrorPath('checks_json', err({ keyword: 'required', instancePath: '/1', params: { missingProperty: 'detail' } }))).toBe('$.checks_json[1].detail');
    expect(formatOutputErrorPath('timings_json', err({ keyword: 'additionalProperties', params: { additionalProperty: 'zzz' } }))).toBe('$.timings_json.zzz');
  });

  it('bracket-quotes non-identifier keys and decodes ~0 / ~1 pointer escapes', () => {
    expect(formatOutputErrorPath('m', err({ instancePath: '/a~1b/c~0d' }))).toBe('$.m["a/b"]["c~d"]');
    expect(formatOutputErrorPath('m', err({ keyword: 'required', params: { missingProperty: 'has-dash' } }))).toBe('$.m["has-dash"]');
  });

  describe.each(Object.keys(STRUCTURED_OUTPUT_SCHEMAS))('end-to-end for %s', (name) => {
    const schema = STRUCTURED_OUTPUT_SCHEMAS[name] as { type?: string; required?: string[]; additionalProperties?: unknown };
    const violationsFor = (value: unknown) => {
      try {
        validateActionOutput(name, JSON.stringify(value));
      } catch (e) {
        expect(e).toBeInstanceOf(ActionOutputSchemaError);
        return (e as ActionOutputSchemaError).violations;
      }
      return [];
    };

    it('root-level type error names the output and the root pointer', () => {
      const wrong = schema.type === 'array' ? { a: 1 } : [1];
      const v = violationsFor(wrong);
      expect(v.length).toBeGreaterThan(0);
      expect(v[0]).toMatchObject({ output: name, path: `$.${name}` });
    });

    it('non-JSON is rejected naming the output', () => {
      expect(() => validateActionOutput(name, '{not json')).toThrow(`$.${name}`);
    });

    if (schema.required?.length) {
      it('required errors name each missing property under the output', () => {
        const target = schema.type === 'array' ? [{}] : {};
        const paths = violationsFor(target).map((x) => x.path);
        const prefix = schema.type === 'array' ? `$.${name}[0]` : `$.${name}`;
        for (const field of schema.required!) expect(paths).toContain(`${prefix}.${field}`);
      });
    }

    if (schema.additionalProperties === false) {
      it('additionalProperties errors name the unexpected property', () => {
        const target = schema.type === 'array' ? [{ zzz_extra: 1 }] : { zzz_extra: 1 };
        const prefix = schema.type === 'array' ? `$.${name}[0]` : `$.${name}`;
        expect(violationsFor(target).map((x) => x.path)).toContain(`${prefix}.zzz_extra`);
      });
    }
  });
});
