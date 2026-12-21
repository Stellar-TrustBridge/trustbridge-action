/**
 * Trace sampling ratio tests (Issue #967).
 *
 * Tracing stays opt-in. The new `trace_sampling_ratio` input must be
 * conservatively off on pull_request runs and for any invalid/out-of-range
 * value, while still allowing operators to opt into a fraction of runs.
 */
import { resolveTraceSamplingRatio } from '../src/inputs';
import {
  clearTraceSpans,
  configureTraceSampling,
  getTraceSamplingRatio,
  getTraceSpans,
  isTracingEnabled,
  resetTraceSampling,
  withSpan,
} from '../src/tracing';

const ORIGINAL_ENV = { ...process.env };

beforeEach(() => {
  clearTraceSpans();
  resetTraceSampling();
  delete process.env['OTEL_TRACES_ENABLED'];
  delete process.env['OTEL_TRACES_EXPORTER'];
});

afterAll(() => {
  Object.assign(process.env, ORIGINAL_ENV);
  resetTraceSampling();
});

describe('resolveTraceSamplingRatio (Issue #967)', () => {
  it('accepts ratios in the inclusive [0, 1] range', () => {
    expect(resolveTraceSamplingRatio('0', 'push')).toBe(0);
    expect(resolveTraceSamplingRatio('0.25', 'push')).toBe(0.25);
    expect(resolveTraceSamplingRatio('1', 'push')).toBe(1);
    expect(resolveTraceSamplingRatio(' 0.5 ', 'push')).toBe(0.5);
  });

  it('defaults to off on pull_request runs (conservative default)', () => {
    expect(resolveTraceSamplingRatio('', 'pull_request')).toBe(0);
    expect(resolveTraceSamplingRatio(undefined, 'pull_request')).toBe(0);
  });

  it('rejects out-of-range, non-numeric and malformed ratios', () => {
    expect(resolveTraceSamplingRatio('-0.1', 'push')).toBe(0);
    expect(resolveTraceSamplingRatio('1.5', 'push')).toBe(0);
    expect(resolveTraceSamplingRatio('not-a-number', 'push')).toBe(0);
    expect(resolveTraceSamplingRatio('NaN', 'push')).toBe(0);
    expect(resolveTraceSamplingRatio('0,5', 'push')).toBe(0);
  });
});

describe('configureTraceSampling (Issue #967)', () => {
  it('records spans when tracing is enabled and the run is sampled', async () => {
    process.env['OTEL_TRACES_ENABLED'] = 'true';
    process.env['OTEL_TRACES_EXPORTER'] = 'none';
    configureTraceSampling(1);
    expect(getTraceSamplingRatio()).toBe(1);
    expect(isTracingEnabled()).toBe(true);

    await withSpan({ name: 'sampled.op' }, async () => 'ok');
    expect(getTraceSpans()).toHaveLength(1);
  });

  it('keeps tracing off when the ratio is zero, even if OTEL is enabled', async () => {
    process.env['OTEL_TRACES_ENABLED'] = 'true';
    process.env['OTEL_TRACES_EXPORTER'] = 'none';
    configureTraceSampling(resolveTraceSamplingRatio('', 'pull_request'));
    expect(isTracingEnabled()).toBe(false);

    await withSpan({ name: 'unsampled.op' }, async () => 'ok');
    expect(getTraceSpans()).toHaveLength(0);
  });

  it('samples deterministically from a supplied random draw', () => {
    process.env['OTEL_TRACES_ENABLED'] = 'true';
    configureTraceSampling(0.5, () => 0.2);
    expect(isTracingEnabled()).toBe(true);
    configureTraceSampling(0.5, () => 0.8);
    expect(isTracingEnabled()).toBe(false);
  });

  it('preserves PII redaction for sampled spans', async () => {
    process.env['OTEL_TRACES_ENABLED'] = 'true';
    process.env['OTEL_TRACES_EXPORTER'] = 'none';
    configureTraceSampling(1);
    const address = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

    await withSpan({ name: 'sampled.pii', attributes: { stellar_address: address } }, async () => 1);
    const span = getTraceSpans()[0];
    expect(span.attributes.stellar_address).not.toContain(address);
    expect(span.attributes.stellar_address).toMatch(/^GAAA\.\.\.AWHF$/);
  });
});

describe('sampling boundary ratios (Issue #1151)', () => {
  it('never samples when the ratio is 0 regardless of the random draw', async () => {
    process.env['OTEL_TRACES_ENABLED'] = 'true';
    process.env['OTEL_TRACES_EXPORTER'] = 'none';
    configureTraceSampling(0, () => 0);
    expect(getTraceSamplingRatio()).toBe(0);
    expect(isTracingEnabled()).toBe(false);

    await withSpan({ name: 'zero.ratio.op' }, async () => 'ok');
    expect(getTraceSpans()).toHaveLength(0);
  });

  it('always samples when the ratio is 1 regardless of the random draw', async () => {
    process.env['OTEL_TRACES_ENABLED'] = 'true';
    process.env['OTEL_TRACES_EXPORTER'] = 'none';
    configureTraceSampling(1, () => 0.999999);
    expect(getTraceSamplingRatio()).toBe(1);
    expect(isTracingEnabled()).toBe(true);

    await withSpan({ name: 'one.ratio.op' }, async () => 'ok');
    expect(getTraceSpans()).toHaveLength(1);
  });

  it('treats a draw exactly equal to the ratio as unsampled', () => {
    process.env['OTEL_TRACES_ENABLED'] = 'true';
    configureTraceSampling(0.5, () => 0.5);
    expect(isTracingEnabled()).toBe(false);
  });
});

describe('span nesting on errors (Issue #1151)', () => {
  it('records a child span and propagates the error when a nested span throws', async () => {
    process.env['OTEL_TRACES_ENABLED'] = 'true';
    process.env['OTEL_TRACES_EXPORTER'] = 'none';
    configureTraceSampling(1);

    await expect(
      withSpan({ name: 'parent.op' }, async () => {
        await withSpan({ name: 'child.op' }, async () => {
          throw new Error('boom');
        });
      }),
    ).rejects.toThrow('boom');

    const spans = getTraceSpans();
    expect(spans.map((s) => s.name)).toEqual(expect.arrayContaining(['parent.op', 'child.op']));
    const child = spans.find((s) => s.name === 'child.op');
    expect(child).toBeDefined();
    expect(child?.status?.code).toBe('ERROR');
  });

  it('marks the outer span as errored when the error escapes the parent', async () => {
    process.env['OTEL_TRACES_ENABLED'] = 'true';
    process.env['OTEL_TRACES_EXPORTER'] = 'none';
    configureTraceSampling(1);

    await expect(
      withSpan({ name: 'outer.op' }, async () => {
        throw new Error('outer-fail');
      }),
    ).rejects.toThrow('outer-fail');

    const outer = getTraceSpans().find((s) => s.name === 'outer.op');
    expect(outer).toBeDefined();
    expect(outer?.status?.code).toBe('ERROR');
  });
});

describe('dedupe of repeated Horizon spans (Issue #1151)', () => {
  it('collapses repeated identical Horizon spans into a single recorded span', async () => {
    process.env['OTEL_TRACES_ENABLED'] = 'true';
    process.env['OTEL_TRACES_EXPORTER'] = 'none';
    configureTraceSampling(1);

    for (let i = 0; i < 3; i += 1) {
      await withSpan({ name: 'horizon.request', attributes: { endpoint: '/accounts' } }, async () => i);
    }

    const horizonSpans = getTraceSpans().filter((s) => s.name === 'horizon.request');
    expect(horizonSpans).toHaveLength(1);
  });

  it('keeps distinct Horizon spans separate', async () => {
    process.env['OTEL_TRACES_ENABLED'] = 'true';
    process.env['OTEL_TRACES_EXPORTER'] = 'none';
    configureTraceSampling(1);

    await withSpan({ name: 'horizon.request', attributes: { endpoint: '/accounts' } }, async () => 1);
    await withSpan({ name: 'horizon.request', attributes: { endpoint: '/payments' } }, async () => 2);

    const horizonSpans = getTraceSpans().filter((s) => s.name === 'horizon.request');
    expect(horizonSpans).toHaveLength(2);
  });
});
