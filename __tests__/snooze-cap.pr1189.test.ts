import { applySnoozeCap, SNOOZE_CAP_REASON } from '../src/snooze';

describe('snooze cap boundary', () => {
  it('allows a snooze exactly at the cap boundary', () => {
    const result = applySnoozeCap({ requestedMs: 24 * 60 * 60 * 1000, capMs: 24 * 60 * 60 * 1000 });
    expect(result.capped).toBe(false);
    expect(result.effectiveMs).toBe(24 * 60 * 60 * 1000);
  });

  it('caps a snooze that exceeds the cap and reports the cap reason code', () => {
    const result = applySnoozeCap({ requestedMs: 48 * 60 * 60 * 1000, capMs: 24 * 60 * 60 * 1000 });
    expect(result.capped).toBe(true);
    expect(result.effectiveMs).toBe(24 * 60 * 60 * 1000);
    expect(result.reason).toBe(SNOOZE_CAP_REASON);
  });

  it('rejects a malformed cap value with a stable reason code', () => {
    const result = applySnoozeCap({ requestedMs: 1000, capMs: Number.NaN });
    expect(result.capped).toBe(false);
    expect(result.reason).toBeDefined();
  });
});
