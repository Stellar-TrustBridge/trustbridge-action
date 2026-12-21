import { parseSnoozeDuration, isSnoozeExpired, SNOOZE_DURATION_REASON } from '../src/snooze';

describe('snooze duration parsing', () => {
  it('parses a valid duration', () => {
    const result = parseSnoozeDuration('1h');
    expect(result.valid).toBe(true);
    expect(result.ms).toBe(60 * 60 * 1000);
  });

  it('rejects malformed durations with a stable reason code', () => {
    const result = parseSnoozeDuration('not-a-duration');
    expect(result.valid).toBe(false);
    expect(result.reason).toBe(SNOOZE_DURATION_REASON);
  });

  it('rejects empty durations', () => {
    const result = parseSnoozeDuration('');
    expect(result.valid).toBe(false);
    expect(result.reason).toBe(SNOOZE_DURATION_REASON);
  });
});

describe('expired snoozes', () => {
  it('reports an expired snooze as expired', () => {
    const now = Date.now();
    expect(isSnoozeExpired({ expiresAt: now - 1000 }, now)).toBe(true);
  });

  it('reports an active snooze as not expired', () => {
    const now = Date.now();
    expect(isSnoozeExpired({ expiresAt: now + 1000 }, now)).toBe(false);
  });
});
