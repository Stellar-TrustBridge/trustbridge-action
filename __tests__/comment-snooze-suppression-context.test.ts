/**
 * Targeted tests for Issue #1100 — `buildSnoozeSuppressionLogContext` in `src/comment.ts`.
 *
 * Covers:
 *   - Happy paths: marker-sourced snooze with issueNumber, reaction-sourced snooze without
 *     issueNumber, exact remainingMs / ISO-8601 expiresAt calculation, and parity with
 *     `SNOOZE_REASON_CODE` / `SNOOZE_AUDIT_CHECK`.
 *   - Edge & failure paths: elapsedMs exceeding snoozeWindowMs (clamped to 0), boundary
 *     zero/exact elapsedMs, missing elapsedMs/lastTimestamp (null / 'unknown'), non-finite
 *     or out-of-range timestamps ('unknown'), repeated-call idempotency, and safe serialization
 *     through `formatStructuredLog`.
 */

import { buildSnoozeSuppressionLogContext } from '../src/comment';
import { formatStructuredLog } from '../src/logger';
import {
  SNOOZE_AUDIT_CHECK,
  SNOOZE_REASON_CODE,
  type SnoozeState,
} from '../src/snooze';

describe('buildSnoozeSuppressionLogContext (Issue #1100)', () => {
  const BASE_TS = Date.parse('2026-12-20T09:00:00.000Z');
  const ONE_HOUR_MS = 3_600_000;

  it('builds marker-sourced structured context with remainingMs, ISO expiresAt, and issueNumber', () => {
    const state: SnoozeState = {
      isSnoozed: true,
      lastStatus: 'fail',
      lastTimestamp: BASE_TS,
      elapsedMs: 900_000,
    };

    const ctx = buildSnoozeSuppressionLogContext(state, ONE_HOUR_MS, 42);

    expect(ctx).toEqual({
      component: 'snooze',
      event: 'snooze_comment_suppressed',
      reason_code: SNOOZE_REASON_CODE,
      check: SNOOZE_AUDIT_CHECK,
      source: 'marker',
      snoozeWindowMs: ONE_HOUR_MS,
      elapsedMs: 900_000,
      remainingMs: 2_700_000,
      expiresAt: '2026-12-20T10:00:00.000Z',
      issueNumber: 42,
    });
  });

  it('sets source to reaction when lastStatus is absent and omits issueNumber when undefined', () => {
    const state: SnoozeState = {
      isSnoozed: true,
      lastTimestamp: BASE_TS,
      elapsedMs: 120_000,
    };

    const ctx = buildSnoozeSuppressionLogContext(state, ONE_HOUR_MS);

    expect(ctx.source).toBe('reaction');
    expect(ctx.remainingMs).toBe(ONE_HOUR_MS - 120_000);
    expect(ctx.expiresAt).toBe('2026-12-20T10:00:00.000Z');
    expect(ctx).not.toHaveProperty('issueNumber');
  });

  it('clamps remainingMs to 0 when elapsedMs equals or exceeds snoozeWindowMs', () => {
    const exactBoundary: SnoozeState = {
      isSnoozed: true,
      lastStatus: 'fail',
      lastTimestamp: BASE_TS,
      elapsedMs: ONE_HOUR_MS,
    };
    expect(buildSnoozeSuppressionLogContext(exactBoundary, ONE_HOUR_MS, 7).remainingMs).toBe(0);

    const exceeded: SnoozeState = {
      isSnoozed: true,
      lastStatus: 'fail',
      lastTimestamp: BASE_TS,
      elapsedMs: ONE_HOUR_MS + 45_000,
    };
    expect(buildSnoozeSuppressionLogContext(exceeded, ONE_HOUR_MS, 7).remainingMs).toBe(0);

    const zeroElapsed: SnoozeState = {
      isSnoozed: true,
      lastStatus: 'pass',
      lastTimestamp: BASE_TS,
      elapsedMs: 0,
    };
    expect(buildSnoozeSuppressionLogContext(zeroElapsed, ONE_HOUR_MS).remainingMs).toBe(ONE_HOUR_MS);
  });

  it('returns null elapsed/remaining and unknown expiresAt when state timestamps are missing', () => {
    const sparseState: SnoozeState = {
      isSnoozed: true,
    };

    const ctx = buildSnoozeSuppressionLogContext(sparseState, ONE_HOUR_MS);

    expect(ctx).toEqual({
      component: 'snooze',
      event: 'snooze_comment_suppressed',
      reason_code: SNOOZE_REASON_CODE,
      check: SNOOZE_AUDIT_CHECK,
      source: 'reaction',
      snoozeWindowMs: ONE_HOUR_MS,
      elapsedMs: null,
      remainingMs: null,
      expiresAt: 'unknown',
    });
  });

  it('falls back to unknown expiresAt for non-finite or out-of-range timestamps without throwing', () => {
    for (const badTs of [Number.NaN, Number.POSITIVE_INFINITY, 1e20]) {
      const ctx = buildSnoozeSuppressionLogContext(
        { isSnoozed: true, lastStatus: 'fail', lastTimestamp: badTs, elapsedMs: 1_000 },
        ONE_HOUR_MS,
      );
      expect(ctx.expiresAt).toBe('unknown');
      expect(ctx.remainingMs).toBe(ONE_HOUR_MS - 1_000);
    }
  });

  it('is idempotent across repeated invocations and preserves stable keys in formatStructuredLog', () => {
    const state: SnoozeState = {
      isSnoozed: true,
      lastStatus: 'fail',
      lastTimestamp: BASE_TS,
      elapsedMs: 60_000,
    };
    const first = buildSnoozeSuppressionLogContext(state, ONE_HOUR_MS, 99);
    const second = buildSnoozeSuppressionLogContext(state, ONE_HOUR_MS, 99);
    expect(first).toEqual(second);

    const formatted = formatStructuredLog('Suppressing duplicate failure comment', first);
    const jsonPart = JSON.parse(formatted.slice(formatted.indexOf('{'))) as Record<string, unknown>;
    expect(jsonPart).toMatchObject({
      component: 'snooze',
      event: 'snooze_comment_suppressed',
      reason_code: SNOOZE_REASON_CODE,
      check: SNOOZE_AUDIT_CHECK,
      issueNumber: 99,
    });
  });
});
