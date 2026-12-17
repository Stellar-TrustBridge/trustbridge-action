/**
 * Issue #1022 — tracing.ts must not carry its own copy of the Horizon client.
 */
import * as horizon from '../src/horizon';
import * as tracing from '../src/tracing';

describe('tracing.ts no longer duplicates the Horizon client', () => {
  it.each([
    'HorizonError',
    'fetchAccount',
    'getTrustlineLimit',
    'deriveWalletLabel',
    'callFriendbot',
  ])('does not export %s', (name) => {
    expect(name in tracing).toBe(false);
    expect(name in horizon).toBe(true);
  });

  it('keeps the span, sampling and export surface', () => {
    for (const name of ['withSpan', 'withHorizonSpan', 'exportSpan', 'configureTraceSampling']) {
      expect(typeof (tracing as Record<string, unknown>)[name]).toBe('function');
    }
  });

  it('inspects HorizonError from horizon.ts without redefining it', () => {
    const err = new horizon.HorizonError('boom', 503);
    expect(err).toBeInstanceOf(horizon.HorizonError);
    expect(err).toBeInstanceOf(Error);
    expect(tracing.horizonStatusClass(err.statusCode as number)).toBe('5xx');
  });

  it('treats a plain Error as transport, not a Horizon status', () => {
    expect(tracing.horizonStatusClass(0)).not.toBe('5xx');
    expect(tracing.safeSpanErrorMessage(new Error('plain'))).toBe('plain');
  });
});
