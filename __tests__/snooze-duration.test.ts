/**
 * Tests for Issue #1036 — formatSnoozeDuration unit tests and
 * emitSnoozeAuditLog field-contract tests.
 *
 * Covers:
 *  - formatSnoozeDuration: undefined, zero, NaN, Infinity, sub-minute,
 *    exact-minute, multi-hour, multi-day, and very large durations.
 *  - emitSnoozeAuditLog: exact structured fields emitted on the log line,
 *    no-op when skipValidation is false, no raw addresses in output.
 */

import * as core from '@actions/core';
import {
  formatSnoozeDuration,
  emitSnoozeAuditLog,
  buildSnoozeAuditLogContext,
  SNOOZE_AUDIT_EVENT,
  SNOOZE_AUDIT_CHECK,
  SNOOZE_REASON_CODE,
  type SnoozeEnforcement,
  type SnoozeState,
} from '../src/snooze';

jest.mock('@actions/core', () => ({
  info: jest.fn(),
  warning: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
}));

// ---------------------------------------------------------------------------
// formatSnoozeDuration
// ---------------------------------------------------------------------------

describe('formatSnoozeDuration', () => {
  it('returns "0m" for undefined', () => {
    expect(formatSnoozeDuration(undefined)).toBe('0m');
  });

  it('returns "0m" for zero', () => {
    expect(formatSnoozeDuration(0)).toBe('0m');
  });

  it('returns "0m" for negative values', () => {
    expect(formatSnoozeDuration(-1000)).toBe('0m');
    expect(formatSnoozeDuration(-60000)).toBe('0m');
  });

  it('returns "0m" for NaN', () => {
    expect(formatSnoozeDuration(NaN)).toBe('0m');
  });

  it('returns "0m" for Infinity', () => {
    expect(formatSnoozeDuration(Infinity)).toBe('0m');
    expect(formatSnoozeDuration(-Infinity)).toBe('0m');
  });

  it('returns "0m" for sub-minute durations (less than 60 000 ms)', () => {
    expect(formatSnoozeDuration(1)).toBe('0m');
    expect(formatSnoozeDuration(30_000)).toBe('0m');
    expect(formatSnoozeDuration(59_999)).toBe('0m');
  });

  it('returns "1m" for exactly one minute', () => {
    expect(formatSnoozeDuration(60_000)).toBe('1m');
  });

  it('returns "59m" for 59 minutes', () => {
    expect(formatSnoozeDuration(59 * 60_000)).toBe('59m');
  });

  it('returns "1h 0m" for exactly one hour', () => {
    expect(formatSnoozeDuration(60 * 60_000)).toBe('1h 0m');
  });

  it('returns "1h 30m" for 90 minutes', () => {
    expect(formatSnoozeDuration(90 * 60_000)).toBe('1h 30m');
  });

  it('returns "2h 15m" for 135 minutes', () => {
    expect(formatSnoozeDuration(135 * 60_000)).toBe('2h 15m');
  });

  it('returns multi-day duration correctly (24h → 24h 0m)', () => {
    expect(formatSnoozeDuration(24 * 60 * 60_000)).toBe('24h 0m');
  });

  it('returns "168h 0m" for exactly 7 days', () => {
    // 7 × 24 × 60 × 60 × 1000 = 604_800_000
    expect(formatSnoozeDuration(7 * 24 * 60 * 60_000)).toBe('168h 0m');
  });

  it('handles a very large duration without crashing', () => {
    // 30 days in ms = 2_592_000_000
    const result = formatSnoozeDuration(30 * 24 * 60 * 60_000);
    expect(result).toMatch(/^\d+h \d+m$/);
    expect(result).toBe('720h 0m');
  });

  it('rounds down sub-minute remainders in multi-hour values', () => {
    // 1h 30m 45s — the 45 seconds should be truncated, not rounded up
    const ms = (60 + 30) * 60_000 + 45_000;
    expect(formatSnoozeDuration(ms)).toBe('1h 30m');
  });
});

// ---------------------------------------------------------------------------
// emitSnoozeAuditLog — field-contract tests
// ---------------------------------------------------------------------------

const WINDOW_MS = 60 * 60 * 1000; // 1 hour
const NOW = Date.UTC(2026, 3, 1, 10, 0, 0);
const STARTED_AT = NOW - 15 * 60 * 1000; // 15 minutes ago

function makeActiveEnforcement(overrides: Partial<SnoozeEnforcement> = {}): SnoozeEnforcement {
  const state: SnoozeState = {
    isSnoozed: true,
    snoozeExpired: false,
    lastStatus: 'fail',
    lastTimestamp: STARTED_AT,
    elapsedMs: NOW - STARTED_AT,
  };
  return {
    skipValidation: true,
    reasonCode: SNOOZE_REASON_CODE,
    commentNotice: 'Validation snoozed.',
    state,
    source: 'marker',
    remainingMs: WINDOW_MS - (NOW - STARTED_AT),
    expiresAt: STARTED_AT + WINDOW_MS,
    ...overrides,
  };
}

function capturedInfoLines(): string[] {
  return (core.info as jest.Mock).mock.calls.map((c) => String(c[0]));
}

function snoozeAuditLines(): string[] {
  return capturedInfoLines().filter((l) => l.includes(SNOOZE_AUDIT_EVENT));
}

describe('emitSnoozeAuditLog — no-op cases', () => {
  it('does nothing when skipValidation is false', () => {
    const enforcement = makeActiveEnforcement({ skipValidation: false });
    emitSnoozeAuditLog(enforcement, WINDOW_MS);
    expect(snoozeAuditLines()).toHaveLength(0);
  });
});

describe('emitSnoozeAuditLog — active snooze fields', () => {
  it('emits exactly one log line when skipValidation is true', () => {
    emitSnoozeAuditLog(makeActiveEnforcement(), WINDOW_MS);
    expect(snoozeAuditLines()).toHaveLength(1);
  });

  it('log line carries the stable event and reason_code fields', () => {
    const enforcement = makeActiveEnforcement();
    emitSnoozeAuditLog(enforcement, WINDOW_MS);
    const line = snoozeAuditLines()[0]!;
    expect(line).toContain(SNOOZE_AUDIT_EVENT);
    expect(line).toContain(SNOOZE_REASON_CODE);
  });

  it('log context contains all required structured fields', () => {
    const enforcement = makeActiveEnforcement();
    const ctx = buildSnoozeAuditLogContext(enforcement, WINDOW_MS, { issueNumber: 42 });

    expect(ctx).toMatchObject({
      component: 'snooze',
      event: SNOOZE_AUDIT_EVENT,
      reason_code: SNOOZE_REASON_CODE,
      check: SNOOZE_AUDIT_CHECK,
      source: 'marker',
      snoozeWindowMs: WINDOW_MS,
    });
    expect(ctx['issueNumber']).toBe(42);
  });

  it('context elapsedMs matches the state elapsedMs', () => {
    const enforcement = makeActiveEnforcement();
    const ctx = buildSnoozeAuditLogContext(enforcement, WINDOW_MS);
    expect(ctx['elapsedMs']).toBe(enforcement.state.elapsedMs);
  });

  it('context remainingMs matches enforcement remainingMs', () => {
    const enforcement = makeActiveEnforcement();
    const ctx = buildSnoozeAuditLogContext(enforcement, WINDOW_MS);
    expect(ctx['remainingMs']).toBe(enforcement.remainingMs);
  });

  it('context expiresAt is an ISO-8601 string matching the enforcement expiresAt', () => {
    const enforcement = makeActiveEnforcement();
    const ctx = buildSnoozeAuditLogContext(enforcement, WINDOW_MS);
    const expectedIso = new Date(enforcement.expiresAt!).toISOString();
    expect(ctx['expiresAt']).toBe(expectedIso);
  });

  it('context carries source=reaction for reaction-based snooze', () => {
    const enforcement = makeActiveEnforcement({ source: 'reaction' });
    const ctx = buildSnoozeAuditLogContext(enforcement, WINDOW_MS);
    expect(ctx['source']).toBe('reaction');
  });

  it('issueNumber is omitted from context when not provided', () => {
    const ctx = buildSnoozeAuditLogContext(makeActiveEnforcement(), WINDOW_MS);
    expect(Object.prototype.hasOwnProperty.call(ctx, 'issueNumber')).toBe(false);
  });
});

describe('emitSnoozeAuditLog — no raw addresses in output', () => {
  it('log line does not contain a Stellar G-address', () => {
    const enforcement = makeActiveEnforcement();
    emitSnoozeAuditLog(enforcement, WINDOW_MS, { issueNumber: 99 });
    const line = snoozeAuditLines()[0]!;
    // No 56-character base32 string starting with G should appear
    expect(line).not.toMatch(/\bG[A-Z2-7]{55}\b/);
  });

  it('log line does not contain user logins (reaction path)', () => {
    const enforcement = makeActiveEnforcement({ source: 'reaction' });
    emitSnoozeAuditLog(enforcement, WINDOW_MS);
    const line = snoozeAuditLines()[0]!;
    expect(line).not.toContain('maintainer-login');
  });
});

describe('emitSnoozeAuditLog — unknown source fallback', () => {
  it('uses "unknown" as source when enforcement.source is undefined', () => {
    const enforcement = makeActiveEnforcement({ source: undefined });
    const ctx = buildSnoozeAuditLogContext(enforcement, WINDOW_MS);
    expect(ctx['source']).toBe('unknown');
  });
});
