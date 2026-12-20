/**
 * Targeted tests for Issue #1098 — `isClawbackStrictFailure` and
 * `countClawbackStrictFailures` in `src/summary.ts`.
 *
 * Covers:
 *   - Happy paths: detecting failed clawback safety checks (`clawback_strict_mode`),
 *     case-insensitive label matching, mixed multi-check results, and digest aggregation.
 *   - Edge & failure paths: warn-mode passing clawback advisories (`passed: true`),
 *     non-clawback failures, empty `checks` / empty `results`, per-result deduplication
 *     when multiple clawback checks fail on the same account, and `formatDigestComment`
 *     clawback annotation output.
 */

import type { ValidationResult } from '../src/checks';
import {
  aggregateDigest,
  countClawbackStrictFailures,
  formatDigestComment,
  isClawbackStrictFailure,
  type DigestEntry,
} from '../src/summary';

function makeResult(checks: Array<{ label: string; passed: boolean }>): ValidationResult {
  return {
    valid: checks.every((c) => c.passed),
    checks,
  } as ValidationResult;
}

describe('isClawbackStrictFailure and countClawbackStrictFailures (Issue #1098)', () => {
  describe('isClawbackStrictFailure', () => {
    it('returns true when a clawback check fails (case-insensitive)', () => {
      expect(
        isClawbackStrictFailure(
          makeResult([
            { label: 'Account exists', passed: true },
            { label: 'USDC clawback safety', passed: false },
          ]),
        ),
      ).toBe(true);

      expect(
        isClawbackStrictFailure(makeResult([{ label: 'EURC CLAWBACK Policy', passed: false }])),
      ).toBe(true);
    });

    it('returns false when a clawback check passes (warn-mode advisory)', () => {
      expect(
        isClawbackStrictFailure(
          makeResult([
            { label: 'Account exists', passed: true },
            { label: 'USDC clawback safety', passed: true },
          ]),
        ),
      ).toBe(false);
    });

    it('returns false for non-clawback failures and empty checks', () => {
      expect(
        isClawbackStrictFailure(
          makeResult([
            { label: 'USDC trustline exists', passed: false },
            { label: 'Minimum XLM reserve', passed: false },
          ]),
        ),
      ).toBe(false);

      expect(isClawbackStrictFailure(makeResult([]))).toBe(false);
    });

    it('returns true when both non-clawback and clawback checks fail together', () => {
      expect(
        isClawbackStrictFailure(
          makeResult([
            { label: 'Minimum XLM reserve', passed: false },
            { label: 'USDC clawback safety', passed: false },
          ]),
        ),
      ).toBe(true);
    });
  });

  describe('countClawbackStrictFailures', () => {
    it('returns 0 for empty results or results with only passing/non-clawback checks', () => {
      expect(countClawbackStrictFailures([])).toBe(0);
      expect(
        countClawbackStrictFailures([
          makeResult([{ label: 'USDC clawback safety', passed: true }]),
          makeResult([{ label: 'USDC trustline exists', passed: false }]),
        ]),
      ).toBe(0);
    });

    it('counts each affected ValidationResult once even if multiple clawback checks fail on it', () => {
      const results: ValidationResult[] = [
        // 1. Two failed clawback checks on the same result -> counts as 1
        makeResult([
          { label: 'USDC clawback safety', passed: false },
          { label: 'EURC clawback safety', passed: false },
        ]),
        // 2. Passing warn-mode clawback advisory -> counts as 0
        makeResult([{ label: 'USDC clawback safety', passed: true }]),
        // 3. Non-clawback failure -> counts as 0
        makeResult([{ label: 'Account exists', passed: false }]),
        // 4. Single failed clawback check -> counts as 1
        makeResult([
          { label: 'Account exists', passed: true },
          { label: 'PYUSD Clawback safety', passed: false },
        ]),
      ];

      expect(countClawbackStrictFailures(results)).toBe(2);
    });

    it('integrates with aggregateDigest and formatDigestComment for strict failures vs warn-mode', () => {
      const entries: DigestEntry[] = [
        {
          issueNumber: 101,
          contributor: 'alice',
          result: makeResult([{ label: 'USDC clawback safety', passed: false }]),
        },
        {
          issueNumber: 102,
          contributor: 'bob',
          result: makeResult([{ label: 'USDC clawback safety', passed: true }]),
        },
        {
          issueNumber: 103,
          contributor: 'carol',
          result: makeResult([{ label: 'Minimum XLM reserve', passed: false }]),
        },
      ];

      const report = aggregateDigest(entries);
      expect(report.clawbackStrictFailureCount).toBe(1);
      expect(report.blockedCount).toBe(2);
      expect(report.readyCount).toBe(1);

      const markdown = formatDigestComment(report);
      expect(markdown).toMatch(/clawback/i);
      expect(markdown).toContain('#101');
    });
  });
});
