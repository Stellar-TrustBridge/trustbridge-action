import {
  isClawbackStrictFailure,
  countClawbackStrictFailures,
  type DigestEntry,
} from '../src/summary';
import type { ValidationResult } from '../src/checks';

function makeResult(overrides: Partial<ValidationResult> = {}): ValidationResult {
  return {
    valid: true,
    checks: [],
    ...overrides,
  } as ValidationResult;
}

describe('isClawbackStrictFailure', () => {
  it('returns true when a clawback safety check fails in strict mode', () => {
    const result = makeResult({
      valid: false,
      checks: [
        {
          label: 'USDC clawback safety',
          passed: false,
          detail: 'Clawback enabled on trustline (clawback_strict_mode)',
        },
      ],
    });

    expect(isClawbackStrictFailure(result)).toBe(true);
  });

  it('returns false when the clawback check passes', () => {
    const result = makeResult({
      valid: true,
      checks: [
        {
          label: 'USDC clawback safety',
          passed: true,
          detail: 'Clawback not enabled',
        },
      ],
    });

    expect(isClawbackStrictFailure(result)).toBe(false);
  });

  it('returns false for a non-clawback failure', () => {
    const result = makeResult({
      valid: false,
      checks: [
        {
          label: 'Account funded',
          passed: false,
          detail: 'Account not funded',
        },
      ],
    });

    expect(isClawbackStrictFailure(result)).toBe(false);
  });

  it('returns false for malformed or empty input', () => {
    expect(isClawbackStrictFailure(makeResult({ checks: [] }))).toBe(false);
    expect(
      isClawbackStrictFailure({ valid: false } as unknown as ValidationResult),
    ).toBe(false);
  });
});

describe('countClawbackStrictFailures', () => {
  function entry(result: ValidationResult): DigestEntry {
    return {
      issueNumber: 1,
      stellarAddress: 'GABC',
      result,
    };
  }

  it('counts only entries blocked by clawback strict mode', () => {
    const entries: DigestEntry[] = [
      entry(
        makeResult({
          valid: false,
          checks: [
            {
              label: 'USDC clawback safety',
              passed: false,
              detail: 'Clawback enabled (clawback_strict_mode)',
            },
          ],
        }),
      ),
      entry(
        makeResult({
          valid: false,
          checks: [
            { label: 'Account funded', passed: false, detail: 'Not funded' },
          ],
        }),
      ),
      entry(
        makeResult({
          valid: true,
          checks: [
            { label: 'USDC clawback safety', passed: true, detail: 'OK' },
          ],
        }),
      ),
    ];

    expect(countClawbackStrictFailures(entries)).toBe(1);
  });

  it('returns 0 for an empty list', () => {
    expect(countClawbackStrictFailures([])).toBe(0);
  });

  it('returns 0 when no entry is a clawback strict failure', () => {
    const entries: DigestEntry[] = [
      entry(
        makeResult({
          valid: false,
          checks: [
            { label: 'Account funded', passed: false, detail: 'Not funded' },
          ],
        }),
      ),
    ];

    expect(countClawbackStrictFailures(entries)).toBe(0);
  });
});
