import * as core from '@actions/core';
import {
  withStructuredFields,
  logError,
  setLogCorrelationId,
  DEFAULT_REASON_CODE,
  DEFAULT_CHECK_LABEL,
  CORRELATION_ID_LOG_KEY,
} from '../src/logger';

jest.mock('@actions/core');

const mockedCore = core as jest.Mocked<typeof core>;

describe('withStructuredFields', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    setLogCorrelationId(undefined);
  });

  it('preserves provided reason_code and check values (happy path)', () => {
    const result = withStructuredFields({
      reason_code: '  AUTH_FAILED  ',
      check: '  token-validity  ',
      component: 'auth',
    });

    expect(result.reason_code).toBe('AUTH_FAILED');
    expect(result.check).toBe('token-validity');
    expect(result.component).toBe('auth');
  });

  it('fills stable defaults when fields are missing or empty', () => {
    const result = withStructuredFields({ reason_code: '   ', check: '' });

    expect(result.reason_code).toBe(DEFAULT_REASON_CODE);
    expect(result.check).toBe(DEFAULT_CHECK_LABEL);
  });

  it('falls back to defaults for malformed non-string field values', () => {
    const result = withStructuredFields({
      reason_code: { nested: true } as unknown as string,
      check: null as unknown as string,
    });

    expect(result.reason_code).toBe(DEFAULT_REASON_CODE);
    expect(result.check).toBe(DEFAULT_CHECK_LABEL);
  });

  it('accepts finite numeric field values and stringifies them', () => {
    const result = withStructuredFields({
      reason_code: 42 as unknown as string,
      check: NaN as unknown as string,
    });

    expect(result.reason_code).toBe('42');
    expect(result.check).toBe(DEFAULT_CHECK_LABEL);
  });

  it('attaches the correlation id when one is set and not supplied', () => {
    setLogCorrelationId('corr-123');
    const result = withStructuredFields({ reason_code: 'OK', check: 'run' });

    expect(result[CORRELATION_ID_LOG_KEY]).toBe('corr-123');
  });

  it('does not override a caller-supplied correlation id', () => {
    setLogCorrelationId('corr-123');
    const result = withStructuredFields({
      reason_code: 'OK',
      check: 'run',
      [CORRELATION_ID_LOG_KEY]: 'caller-id',
    });

    expect(result[CORRELATION_ID_LOG_KEY]).toBe('caller-id');
  });
});

describe('logError context handling', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    setLogCorrelationId(undefined);
  });

  it('logs the error message with structured context (happy path)', () => {
    logError(new Error('boom'), {
      reason_code: 'RUN_FAILED',
      check: 'execute',
      component: 'runner',
    });

    expect(mockedCore.error).toHaveBeenCalledTimes(1);
    const [message, properties] = mockedCore.error.mock.calls[0];
    expect(message).toContain('boom');
    expect(properties).toMatchObject({
      reason_code: 'RUN_FAILED',
      check: 'execute',
      component: 'runner',
    });
  });

  it('applies structured defaults when context is omitted', () => {
    logError(new Error('no context'));

    expect(mockedCore.error).toHaveBeenCalledTimes(1);
    const [, properties] = mockedCore.error.mock.calls[0];
    expect(properties).toMatchObject({
      reason_code: DEFAULT_REASON_CODE,
      check: DEFAULT_CHECK_LABEL,
    });
  });

  it('redacts sensitive values in the error message and context', () => {
    const address = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
    logError(new Error(`failed for ${address}`), {
      reason_code: 'AUTH_FAILED',
      check: 'auth',
      stellarAddress: address,
      token: 'super-secret-token',
    });

    expect(mockedCore.error).toHaveBeenCalledTimes(1);
    const [message, properties] = mockedCore.error.mock.calls[0];
    expect(message).not.toContain(address);
    expect(message).toContain('GA5Z...KZVN');
    expect(JSON.stringify(properties)).not.toContain('super-secret-token');
  });

  it('handles non-Error thrown values without throwing', () => {
    expect(() => logError('plain string failure' as unknown as Error)).not.toThrow();
    expect(mockedCore.error).toHaveBeenCalledTimes(1);
    const [message] = mockedCore.error.mock.calls[0];
    expect(message).toContain('plain string failure');
  });
});
