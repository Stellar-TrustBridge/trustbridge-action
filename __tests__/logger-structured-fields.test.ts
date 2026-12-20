/**
 * Targeted tests for Issue #1101 — `withStructuredFields` and `logError` context handling.
 *
 * Covers:
 *   - Happy paths: string trimming, finite numeric coercion, caller metadata preservation,
 *     correlation ID injection & explicit override.
 *   - Edge & failure paths: blank/whitespace strings, null/undefined/boolean/object/array
 *     and non-finite numeric (`NaN`, `Infinity`) fallbacks to `DEFAULT_REASON_CODE` /
 *     `DEFAULT_CHECK_LABEL`, caller context immutability, secret/JWT/G/C/M-address/URL
 *     redaction, circular references, and excessive nesting depth in `logError`.
 */

import * as core from '@actions/core';
import {
  CORRELATION_ID_LOG_KEY,
  DEFAULT_CHECK_LABEL,
  DEFAULT_REASON_CODE,
  formatStructuredLog,
  logError,
  setLogCorrelationId,
  withStructuredFields,
  type LogContext,
} from '../src/logger';

const VALID_G = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const VALID_C = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM';
const VALID_M = 'M' + 'A'.repeat(68);
const SAMPLE_JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.signatureTokenValue12345';
const SAMPLE_GH_TOKEN = 'ghp_1234567890abcdef1234567890abcdef1234';

function parseStructuredLine(raw: string): { message: string; context: Record<string, unknown> } {
  const jsonStart = raw.indexOf('{');
  expect(jsonStart).toBeGreaterThan(-1);
  return {
    message: raw.slice(0, jsonStart).trim(),
    context: JSON.parse(raw.slice(jsonStart)) as Record<string, unknown>,
  };
}

describe('withStructuredFields and logError context handling (Issue #1101)', () => {
  let errorSpy: jest.SpyInstance;
  let infoSpy: jest.SpyInstance;
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    setLogCorrelationId(undefined);
    errorSpy = jest.spyOn(core, 'error').mockImplementation(() => undefined);
    infoSpy = jest.spyOn(core, 'info').mockImplementation(() => undefined);
    warnSpy = jest.spyOn(core, 'warning').mockImplementation(() => undefined);
  });

  afterEach(() => {
    setLogCorrelationId(undefined);
    jest.restoreAllMocks();
  });

  describe('withStructuredFields', () => {
    it('fills default reason_code and check when called with no argument or empty object', () => {
      expect(withStructuredFields()).toEqual({
        reason_code: DEFAULT_REASON_CODE,
        check: DEFAULT_CHECK_LABEL,
      });
      expect(withStructuredFields({})).toEqual({
        reason_code: DEFAULT_REASON_CODE,
        check: DEFAULT_CHECK_LABEL,
      });
    });

    it('trims valid string values and preserves caller fields without mutating input', () => {
      const input: LogContext = {
        reason_code: '  HORIZON_TIMEOUT  ',
        check: '  trustline_lookup  ',
        attempt: 2,
        endpoint: 'testnet',
      };
      const snapshot = { ...input };

      const normalized = withStructuredFields(input);

      expect(normalized).toEqual({
        reason_code: 'HORIZON_TIMEOUT',
        check: 'trustline_lookup',
        attempt: 2,
        endpoint: 'testnet',
      });
      expect(input).toEqual(snapshot);
    });

    it('coerces finite numbers for reason_code and check into strings and falls back for non-finite numbers', () => {
      expect(withStructuredFields({ reason_code: 503, check: 0 })).toMatchObject({
        reason_code: '503',
        check: '0',
      });

      expect(
        withStructuredFields({ reason_code: Number.NaN, check: Number.POSITIVE_INFINITY }),
      ).toMatchObject({
        reason_code: DEFAULT_REASON_CODE,
        check: DEFAULT_CHECK_LABEL,
      });
      expect(
        withStructuredFields({ reason_code: Number.NEGATIVE_INFINITY, check: Number.NaN }),
      ).toMatchObject({
        reason_code: DEFAULT_REASON_CODE,
        check: DEFAULT_CHECK_LABEL,
      });
    });

    it('falls back to defaults for whitespace, nullish, boolean, array, and object field values', () => {
      const badValues: unknown[] = ['', '   \t\n  ', null, undefined, true, false, [], { a: 1 }];
      for (const bad of badValues) {
        const result = withStructuredFields({ reason_code: bad, check: bad });
        expect(result.reason_code).toBe(DEFAULT_REASON_CODE);
        expect(result.check).toBe(DEFAULT_CHECK_LABEL);
      }
    });

    it('injects active correlation_id unless caller explicitly provided one', () => {
      setLogCorrelationId('tb-corr-1101');
      expect(withStructuredFields({ check: 'soroban' })).toMatchObject({
        [CORRELATION_ID_LOG_KEY]: 'tb-corr-1101',
        reason_code: DEFAULT_REASON_CODE,
        check: 'soroban',
      });

      expect(
        withStructuredFields({
          [CORRELATION_ID_LOG_KEY]: 'tb-caller-override',
          reason_code: 'SOROBAN_UNREACHABLE',
        }),
      ).toMatchObject({
        [CORRELATION_ID_LOG_KEY]: 'tb-caller-override',
        reason_code: 'SOROBAN_UNREACHABLE',
        check: DEFAULT_CHECK_LABEL,
      });
    });
  });

  describe('logError context handling', () => {
    it('emits structured JSON solely via core.error with normalized defaults when context is omitted', () => {
      logError('Horizon verification failed');

      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(infoSpy).not.toHaveBeenCalled();
      expect(warnSpy).not.toHaveBeenCalled();

      const parsed = parseStructuredLine(String(errorSpy.mock.calls[0][0]));
      expect(parsed.message).toBe('Horizon verification failed');
      expect(parsed.context).toEqual({
        reason_code: DEFAULT_REASON_CODE,
        check: DEFAULT_CHECK_LABEL,
      });
    });

    it('emits active correlation_id and normalized caller fields on error path', () => {
      setLogCorrelationId('tb-err-99');
      logError('Trustline check blocked', {
        reason_code: ' TRUSTLINE_UNAUTHORIZED ',
        check: ' trustline_auth ',
        status: 403,
      });

      const parsed = parseStructuredLine(String(errorSpy.mock.calls[0][0]));
      expect(parsed.context).toMatchObject({
        [CORRELATION_ID_LOG_KEY]: 'tb-err-99',
        reason_code: 'TRUSTLINE_UNAUTHORIZED',
        check: 'trustline_auth',
        status: 403,
      });
    });

    it('redacts G/C/M addresses, JWTs, secrets, and credentialed Horizon URLs in message and nested context', () => {
      logError(`Lookup failed for ${VALID_G} contract=${VALID_C} muxed=${VALID_M} jwt=${SAMPLE_JWT}`, {
        reason_code: 'HORIZON_ERROR',
        check: 'account_lookup',
        stellarAddress: VALID_G,
        contractId: VALID_C,
        horizonUrl: `https://horizon.example.org/accounts/${VALID_G}?api_key=abc123`,
        authorization: `Bearer ${SAMPLE_GH_TOKEN}`,
        nested: {
          token: SAMPLE_GH_TOKEN,
          rawError: `Upstream rejected ${VALID_C} with ${SAMPLE_JWT}`,
        },
      });

      const line = String(errorSpy.mock.calls[0][0]);
      expect(line).not.toContain(VALID_G);
      expect(line).not.toContain(VALID_C);
      expect(line).not.toContain(VALID_M);
      expect(line).not.toContain(SAMPLE_JWT);
      expect(line).not.toContain(SAMPLE_GH_TOKEN);
      expect(line).not.toContain('abc123');

      const parsed = parseStructuredLine(line);
      expect(parsed.context.authorization).toBe('[REDACTED]');
      expect((parsed.context.nested as Record<string, unknown>).token).toBe('[REDACTED]');
    });

    it('handles circular references and deeply nested payloads safely without throwing', () => {
      const circular: Record<string, unknown> = { label: 'root' };
      circular.self = circular;

      let deep: Record<string, unknown> = { leaf: 'bottom' };
      for (let i = 0; i < 14; i += 1) {
        deep = { child: deep };
      }

      expect(() =>
        logError('Malformed error payload', {
          reason_code: 'PAYLOAD_ERROR',
          check: 'diagnostics',
          circular,
          deep,
        }),
      ).not.toThrow();

      const line = String(errorSpy.mock.calls[0][0]);
      expect(line).toContain('[CIRCULAR]');
      expect(line).toContain('[REDACTED_DEPTH_EXCEEDED]');
      expect(formatStructuredLog('check', { circular })).toContain('[CIRCULAR]');
    });
  });
});
