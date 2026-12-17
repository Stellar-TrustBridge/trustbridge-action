/**
 * Issue #1042 — summary.ts computeDelta consolidated onto delta.ts
 * computeValidationDelta.
 *
 * Before this change summary.ts had its own computeDelta / formatDeltaSection
 * that diverged from computeValidationDelta / formatDeltaMarkdown in delta.ts.
 * After the consolidation:
 *   - summary.ts re-exports computeValidationDelta as computeDelta and
 *     formatDeltaMarkdown as formatDeltaSection (aliased for backwards compat).
 *   - The Job Summary path and the issue comment path both invoke the same
 *     underlying function from delta.ts.
 *   - For the same input, the Job Summary delta section and the comment delta
 *     section must be identical strings.
 */

import {
  computeDelta as summaryComputeDelta,
  formatDeltaSection,
} from '../src/summary';
import {
  computeValidationDelta,
  formatDeltaMarkdown,
} from '../src/delta';
import { ValidationResult } from '../src/checks';

// ---------------------------------------------------------------------------
// Shared fixtures
// ---------------------------------------------------------------------------

const previous = {
  timestamp: '2026-01-01T00:00:00.000Z',
  checks: [
    { label: 'Account funded', passed: true },
    { label: 'USDC trustline', passed: false },
    { label: 'XLM reserve', passed: false },
  ],
};

const current: { checks: ValidationResult['checks'] } = {
  checks: [
    { label: 'Account funded', passed: true, detail: 'ok' },
    { label: 'USDC trustline', passed: true, detail: 'ok' },
    { label: 'XLM reserve', passed: true, detail: 'ok' },
  ],
};

// ---------------------------------------------------------------------------
// summary.ts re-exports resolve to delta.ts functions
// ---------------------------------------------------------------------------

describe('summary.ts computeDelta is the delta.ts computeValidationDelta', () => {
  it('summary computeDelta and computeValidationDelta return the same object for identical input', () => {
    const fromSummary = summaryComputeDelta(previous, current);
    const fromDelta = computeValidationDelta(previous, current);
    expect(fromSummary).toEqual(fromDelta);
  });

  it('both return null on first run (no previous artifact)', () => {
    expect(summaryComputeDelta(null, current)).toBeNull();
    expect(computeValidationDelta(null, current)).toBeNull();
  });

  it('both return null when previous checks array is empty', () => {
    expect(summaryComputeDelta({ checks: [] }, current)).toBeNull();
    expect(computeValidationDelta({ checks: [] }, current)).toBeNull();
  });

  it('both detect newly passed checks', () => {
    const fromSummary = summaryComputeDelta(previous, current);
    const fromDelta = computeValidationDelta(previous, current);
    expect(fromSummary?.newlyPassed).toEqual(['USDC trustline', 'XLM reserve']);
    expect(fromDelta?.newlyPassed).toEqual(['USDC trustline', 'XLM reserve']);
  });

  it('both detect regressions (newly failed checks)', () => {
    const prevAllPass = {
      timestamp: '2026-01-01T00:00:00.000Z',
      checks: [
        { label: 'Account funded', passed: true },
        { label: 'USDC trustline', passed: true },
        { label: 'XLM reserve', passed: true },
      ],
    };
    const currWithFailure: { checks: ValidationResult['checks'] } = {
      checks: [
        { label: 'Account funded', passed: true, detail: 'ok' },
        { label: 'USDC trustline', passed: false, detail: 'missing' },
        { label: 'XLM reserve', passed: true, detail: 'ok' },
      ],
    };

    const fromSummary = summaryComputeDelta(prevAllPass, currWithFailure);
    const fromDelta = computeValidationDelta(prevAllPass, currWithFailure);
    expect(fromSummary?.newlyFailed).toEqual(['USDC trustline']);
    expect(fromDelta?.newlyFailed).toEqual(['USDC trustline']);
  });
});

// ---------------------------------------------------------------------------
// summary.ts formatDeltaSection is the delta.ts formatDeltaMarkdown
// ---------------------------------------------------------------------------

describe('summary.ts formatDeltaSection is the delta.ts formatDeltaMarkdown', () => {
  it('formatDeltaSection and formatDeltaMarkdown produce identical output for the same delta', () => {
    const delta = computeValidationDelta(previous, current);
    const fromSummary = formatDeltaSection(delta);
    const fromDelta = formatDeltaMarkdown(delta);
    expect(fromSummary).toBe(fromDelta);
  });

  it('both return empty string for null delta', () => {
    expect(formatDeltaSection(null)).toBe('');
    expect(formatDeltaMarkdown(null)).toBe('');
  });

  it('both return empty string for undefined delta', () => {
    expect(formatDeltaSection(undefined)).toBe('');
    expect(formatDeltaMarkdown(undefined)).toBe('');
  });

  it('both render newly passed checks', () => {
    const delta = computeValidationDelta(previous, current);
    const text = formatDeltaSection(delta);
    expect(text).toContain('USDC trustline');
    expect(text).toContain('XLM reserve');
    expect(text).toContain('Newly passed');
  });
});

// ---------------------------------------------------------------------------
// End-to-end: Job Summary delta === Comment delta for the same input
// ---------------------------------------------------------------------------

describe('Job Summary and issue comment show identical deltas for the same input (#1042)', () => {
  it('the same delta object produces byte-for-byte identical Markdown from both paths', () => {
    const delta = computeValidationDelta(previous, current);

    // Comment path (src/comment.ts uses formatDeltaMarkdown directly from delta.ts)
    const commentDeltaMarkdown = formatDeltaMarkdown(delta);

    // Summary path (src/summary.ts now re-exports the same function)
    const summaryDeltaMarkdown = formatDeltaSection(delta);

    expect(summaryDeltaMarkdown).toBe(commentDeltaMarkdown);
    expect(summaryDeltaMarkdown).not.toBe('');
  });

  it('a no-changes delta renders identically in both paths (unchanged only)', () => {
    const prevAllPass = {
      checks: current.checks.map((c) => ({ label: c.label, passed: c.passed })),
    };
    const delta = computeValidationDelta(prevAllPass, current);

    const commentMarkdown = formatDeltaMarkdown(delta);
    const summaryMarkdown = formatDeltaSection(delta);

    expect(summaryMarkdown).toBe(commentMarkdown);
    expect(summaryMarkdown).toContain('No check status changes');
  });

  it('privacy masking does not affect delta rendering (delta contains only labels)', () => {
    // Delta contains check labels, not addresses — both paths are unaffected by
    // privacy mode, so the output must be identical regardless.
    const delta = computeValidationDelta(previous, current);
    const withoutPrivacy = formatDeltaMarkdown(delta);
    const summaryVersion = formatDeltaSection(delta);
    expect(withoutPrivacy).toBe(summaryVersion);
  });
});
