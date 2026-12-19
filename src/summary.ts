import { ValidationResult } from './checks';
import { privacyMaskAddress, computeValidationDelta, formatDeltaMarkdown } from './delta';
import { CircuitOpenMetrics } from './resilience';
import { CHECK_KINDS, type CheckKind } from './metrics';

// ---------------------------------------------------------------------------
// #1042 — Re-export delta helpers from delta.ts so the Job Summary and the
// issue comment both use the same implementation.
// ---------------------------------------------------------------------------

/**
 * Compute the delta between two successive validation results.
 * Delegates to `computeValidationDelta` in delta.ts so the Job Summary
 * and the issue comment always use the same comparison logic.
 *
 * @deprecated Internal use: import directly from `delta.ts` for new code.
 *   This re-export exists only to avoid breaking any existing callers.
 */
export { computeValidationDelta as computeDelta } from './delta';

/**
 * Render a Markdown delta section.
 * Delegates to `formatDeltaMarkdown` in delta.ts.
 *
 * @deprecated Internal use: import directly from `delta.ts` for new code.
 *   This re-export exists only to avoid breaking any existing callers.
 */
export { formatDeltaMarkdown as formatDeltaSection } from './delta';

export interface CheckSummary {
  total: number;
  passed: number;
  failed: number;
  failedLabels: string[];
}

export function summarizeChecks(result: ValidationResult): CheckSummary {
  const failedLabels = result.checks
    .filter((check) => !check.passed)
    .map((check) => check.label);

  return {
    total: result.checks.length,
    passed: result.checks.length - failedLabels.length,
    failed: failedLabels.length,
    failedLabels,
  };
}

// ---------------------------------------------------------------------------
// Issue #899 — per-check skipped classification for job outcome metrics
// ---------------------------------------------------------------------------

// The bounded `CHECK_KINDS` label set lives in src/metrics.ts so the metrics
// module stays free of a runtime dependency on checks/summary.
export { CHECK_KINDS };
export type { CheckKind };

/**
 * Detail prefixes the check builders in `src/checks.ts` use for a row that
 * was not actually evaluated (missing prerequisite, Horizon unreachable,
 * circuit open, rate budget exhausted).
 */
const SKIPPED_DETAIL_PATTERN = /^(Cannot verify|Check skipped)\b/;

/** True when a check row was not evaluated and only reports why. */
export function isCheckSkipped(check: { detail?: unknown }): boolean {
  return typeof check.detail === 'string' && SKIPPED_DETAIL_PATTERN.test(check.detail.trim());
}

/** Map a check label to its bounded {@link CheckKind}. */
export function classifyCheckKind(label: string): CheckKind {
  const l = (typeof label === 'string' ? label : '').toLowerCase();
  if (l.includes('horizon')) return 'horizon_available';
  if (l.includes('account funded')) return 'account_funded';
  if (l.includes('clawback')) return 'clawback';
  if (l.includes('trustline limit')) return 'trustline_limit';
  if (l.includes('trustline')) return 'trustline';
  if (l.includes('xlm reserve') || l.includes('xlm balance')) return 'xlm_reserve';
  if (l.includes('minimum balance')) return 'asset_balance';
  if (l.includes('home domain')) return 'home_domain';
  return 'other';
}

/**
 * Kinds of every skipped check in `result`, in check order. A kind repeats
 * when several rows of the same kind were skipped.
 */
export function listSkippedCheckKinds(result: Pick<ValidationResult, 'checks'>): CheckKind[] {
  const checks = Array.isArray(result?.checks) ? result.checks : [];
  return checks.filter((c) => isCheckSkipped(c)).map((c) => classifyCheckKind(c.label));
}

export function formatFailureSummary(result: ValidationResult): string {
  const summary = summarizeChecks(result);
  return summary.failedLabels.length > 0
    ? summary.failedLabels.join(', ')
    : 'none';
}

// ---------------------------------------------------------------------------
// Issue #981 — skip-when-label audit-friendly summary line
// ---------------------------------------------------------------------------

/**
 * Returns the audit-friendly summary line when a ValidationResult was
 * produced by a skip-when-label gate (Issue #981).
 *
 * Returns the `remediation` field (which carries the
 * `SkipWhenLabelResult.summaryLine`) when every check row says 'Skipped'
 * and the reason_code is `LABEL_SKIP`. Returns `undefined` for any other
 * result so callers can safely do `formatSkipWhenLabelSummary(result) ?? ''`.
 */
export function formatSkipWhenLabelSummary(result: Pick<ValidationResult, 'checks' | 'reasonCode' | 'remediation'>): string | undefined {
  if (result.reasonCode !== 'LABEL_SKIP') return undefined;
  if (!Array.isArray(result.checks) || result.checks.length === 0) return undefined;
  if (!result.checks.every((c) => c.detail === 'Skipped')) return undefined;
  return result.remediation ?? '⏭️ Validation skipped (skip_when_label).';
}

// ---------------------------------------------------------------------------
// #788 — Circuit-open metrics in the Job Summary
// ---------------------------------------------------------------------------

/**
 * Render a Job Summary section explaining why Horizon checks paused. Returns
 * an empty string when the circuit is not open. Only the error class name is
 * shown; raw Horizon bodies and error messages are never included.
 */
export function formatCircuitOpenSummary(metrics: CircuitOpenMetrics | null | undefined): string {
  if (!metrics || metrics.state !== 'open') return '';
  const seconds = Math.round(Math.max(0, metrics.openDurationMs) / 1000);
  const errorClass = metrics.lastErrorClass ?? 'unknown';
  return [
    '### ⚡ Horizon circuit breaker open',
    '',
    '| Metric | Value |',
    '| --- | --- |',
    `| Open duration | ${seconds}s |`,
    `| Last error class | \`${errorClass}\` |`,
    `| Consecutive failures | ${metrics.consecutiveFailures} |`,
    '',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// #324 — Weekly digest mode
// ---------------------------------------------------------------------------

/**
 * A single entry in the digest, representing one issue/address validation run.
 */
export interface DigestEntry {
  /** GitHub issue number (e.g. 42). */
  issueNumber: number;
  /** Stellar address validated. Redacted when privacyMode is true. */
  stellarAddress: string;
  /** Validation result for this entry. */
  result: ValidationResult;
  /** ISO-8601 timestamp of this validation run. */
  validatedAt?: string;
  /** Optional issue title for display purposes. */
  issueTitle?: string;
}

/**
 * Aggregated digest across multiple `DigestEntry` items, produced by
 * `aggregateDigest`.
 */
export interface DigestReport {
  /** Total issues validated. */
  totalIssues: number;
  /** Number of issues where all checks passed. */
  readyCount: number;
  /** Number of issues where at least one check failed. */
  blockedCount: number;
  /**
   * Number of issues blocked specifically by `clawback_strict_mode`
   * (Issue #725). Counted separately from warn-mode clawback warnings so the
   * digest can distinguish a policy block from an informational warning.
   */
  clawbackStrictFailureCount: number;
  /** Ready rate as a percentage string (e.g. "66.7%"). */
  readyRate: string;
  /** Entries that are fully ready (all checks pass). */
  readyEntries: DigestEntry[];
  /** Entries that have at least one failed check. */
  blockedEntries: DigestEntry[];
  /** ISO-8601 digest generation timestamp. */
  generatedAt: string;
  /** Whether address redaction is active. */
  privacyMode: boolean;
}

/**
 * Detect a clawback strict-mode failure in a `ValidationResult`
 * (Issue #725).
 *
 * `checks.ts` emits a dedicated `"<ASSET> clawback safety"` check that only
 * fails when the matched trustline has clawback enabled *and*
 * `clawback_strict_mode` is on — so a failed clawback check is by definition a
 * strict-mode block, never a warn-mode advisory.
 */
export function isClawbackStrictFailure(result: ValidationResult): boolean {
  return result.checks.some(
    (check) => !check.passed && /clawback/i.test(check.label),
  );
}

/** Count how many of `results` failed because of `clawback_strict_mode`. */
export function countClawbackStrictFailures(
  results: ValidationResult[],
): number {
  return results.filter(isClawbackStrictFailure).length;
}

/**
 * Maximum number of entries listed per section in the Markdown digest.
 * Caps the comment size on large Wave issues (e.g. 200+ contributors).
 */
export const DIGEST_MAX_LISTED_ISSUES = 50;

/**
 * Aggregate multiple `DigestEntry` items into a `DigestReport`.
 *
 * - When `privacyMode` is true, addresses are hashed (sha256 prefix) in the
 *   report so the digest can be posted publicly without leaking contributor
 *   addresses.
 * - Entries are capped at `DIGEST_MAX_LISTED_ISSUES` per section to keep
 *   comment size within GitHub limits.
 *
 * @param entries  One entry per issue/address validation run.
 * @param options  Aggregation options.
 */
export function aggregateDigest(
  entries: DigestEntry[],
  options: { privacyMode?: boolean; now?: string } = {},
): DigestReport {
  const privacyMode = Boolean(options.privacyMode);
  const generatedAt = options.now ?? new Date().toISOString();

  // Apply privacy masking to addresses only when privacyMode is on.
  const maskedEntries: DigestEntry[] = entries.map((entry) => ({
    ...entry,
    stellarAddress: privacyMode
      ? privacyMaskAddress(entry.stellarAddress, true)
      : entry.stellarAddress,
  }));

  const readyEntries = maskedEntries.filter((e) => e.result.valid);
  const blockedEntries = maskedEntries.filter((e) => !e.result.valid);
  const totalIssues = maskedEntries.length;
  const readyCount = readyEntries.length;
  const blockedCount = blockedEntries.length;
  const readyRateNum = totalIssues > 0 ? (readyCount / totalIssues) * 100 : 0;
  const readyRate = `${readyRateNum.toFixed(1)}%`;

  return {
    totalIssues,
    readyCount,
    blockedCount,
    clawbackStrictFailureCount: countClawbackStrictFailures(
      maskedEntries.map((e) => e.result),
    ),
    readyRate,
    readyEntries: readyEntries.slice(0, DIGEST_MAX_LISTED_ISSUES),
    blockedEntries: blockedEntries.slice(0, DIGEST_MAX_LISTED_ISSUES),
    generatedAt,
    privacyMode,
  };
}

/**
 * Format a `DigestReport` as a Markdown string suitable for posting as a
 * GitHub issue comment.
 *
 * - Lists ready and blocked contributors with their issue numbers and
 *   (optionally redacted) addresses.
 * - Caps each section at `DIGEST_MAX_LISTED_ISSUES` with a note when
 *   truncated.
 * - Includes a machine-readable gate summary (ready/blocked counts).
 */
/**
 * Emoji-free mode (Issue #961): enterprise log drains that strip or mangle
 * non-ASCII symbols get stable ASCII tokens instead.
 */
const EMOJI_REPLACEMENTS: ReadonlyArray<[RegExp, string]> = [
  [/✅/gu, '[PASS]'],
  [/❌/gu, '[FAIL]'],
  [/⚠️?/gu, '[WARN]'],
  [/⏸️?/gu, '[PAUSED]'],
  [/✓/gu, '[OK]'],
  [/💤/gu, '[SNOOZED]'],
];

/** Replace known status emoji with ASCII tokens and drop any remaining pictographs. */
export function stripEmoji(markdown: string): string {
  if (typeof markdown !== 'string') throw new Error('summary: stripEmoji expects a string');
  let out = markdown;
  for (const [re, token] of EMOJI_REPLACEMENTS) out = out.replace(re, token);
  return out
    .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, '')
    .replace(/[ \t]{2,}/g, ' ');
}

export function formatDigestComment(report: DigestReport, options: { emojiFree?: boolean } = {}): string {
  const body = formatDigestCommentRaw(report);
  return options.emojiFree ? stripEmoji(body) : body;
}

function formatDigestCommentRaw(report: DigestReport): string {
  const clawbackStrictFailureCount = report.clawbackStrictFailureCount ?? 0;
  const lines: string[] = [
    '<!-- trustbridge-action:digest -->',
    '## TrustBridge — Weekly Wallet Digest',
    '',
    `_Generated: \`${report.generatedAt}\`_`,
    `_Privacy mode: ${report.privacyMode ? '**on** (addresses hashed)' : 'off'}_`,
    '',
    '### Summary',
    '',
    `| Metric | Value |`,
    `| --- | --- |`,
    `| Total issues checked | **${report.totalIssues}** |`,
    `| ✅ Ready | **${report.readyCount}** |`,
    `| ❌ Blocked | **${report.blockedCount}** |`,
    `| Ready rate | **${report.readyRate}** |`,
  ];

  // Issue #725: strict clawback blocks are counted (and labelled) separately
  // from every other blocked contributor so triage can distinguish a policy
  // block from a missing trustline or low reserve.
  if (clawbackStrictFailureCount > 0) {
    lines.push(
      `| 🚫 Clawback strict blocks | **${clawbackStrictFailureCount}** |`,
    );
  }

  lines.push('');

  // Blocked section
  if (report.blockedEntries.length > 0) {
    lines.push('### ❌ Blocked contributors', '');
    for (const entry of report.blockedEntries) {
      const failedLabels = entry.result.checks
        .filter((c) => !c.passed)
        .map((c) => c.label)
        .join(', ');
      const title = entry.issueTitle ? ` — ${entry.issueTitle}` : '';
      const clawbackSuffix = isClawbackStrictFailure(entry.result)
        ? ' (`CLAWBACK_STRICT_MODE`)'
        : '';
      lines.push(
        `- **#${entry.issueNumber}**${title}: \`${entry.stellarAddress}\` — ❌ ${failedLabels}${clawbackSuffix}`,
      );
    }
    if (report.blockedCount > DIGEST_MAX_LISTED_ISSUES) {
      lines.push(
        `- _… and ${report.blockedCount - DIGEST_MAX_LISTED_ISSUES} more (capped at ${DIGEST_MAX_LISTED_ISSUES})_`,
      );
    }
    lines.push('');
  }

  // Ready section
  if (report.readyEntries.length > 0) {
    lines.push('### ✅ Ready contributors', '');
    for (const entry of report.readyEntries) {
      const title = entry.issueTitle ? ` — ${entry.issueTitle}` : '';
      lines.push(`- **#${entry.issueNumber}**${title}: \`${entry.stellarAddress}\` — ✅ all checks pass`);
    }
    if (report.readyCount > DIGEST_MAX_LISTED_ISSUES) {
      lines.push(
        `- _… and ${report.readyCount - DIGEST_MAX_LISTED_ISSUES} more (capped at ${DIGEST_MAX_LISTED_ISSUES})_`,
      );
    }
    lines.push('');
  }

  lines.push(
    '---',
    '_Posted by [trustbridge-action](https://github.com/Stellar-TrustBridge/trustbridge-action) — digest mode_',
  );

  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// #780 — Job Summary markdown size guard
// ---------------------------------------------------------------------------

/**
 * GitHub rejects step summaries larger than 1 MiB (1,048,576 bytes). Large
 * batch results must be truncated before `core.summary.write()` so the Wave
 * results are never silently dropped.
 */
export const JOB_SUMMARY_MAX_BYTES = 1024 * 1024;

/** Stable marker appended to every truncated Job Summary. */
export const JOB_SUMMARY_TRUNCATED_MARKER = '<!-- trustbridge-action:summary-truncated -->';

/**
 * True when the runner exposes a Job Summary file (`GITHUB_STEP_SUMMARY`).
 *
 * github.com runners always set it. GHES runners only set it on releases
 * that support Job Summaries; elsewhere `core.summary.write()` throws and
 * `writeJobSummary()` (src/metrics.ts) skips the summary without failing the
 * run. The size limit, when supported, is the same
 * {@link JOB_SUMMARY_MAX_BYTES} on both. See
 * docs/GHES_COMPATIBILITY.md#actions-outputs-summaries-and-annotations-issue-897.
 */
export function isJobSummaryAvailable(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return Boolean(env && typeof env.GITHUB_STEP_SUMMARY === 'string' && env.GITHUB_STEP_SUMMARY !== '');
}

export interface JobSummaryGuardResult {
  markdown: string;
  truncated: boolean;
  /** UTF-8 byte length of the original markdown. */
  originalBytes: number;
}

/**
 * Ensure `markdown` fits within the GitHub Job Summary size limit.
 *
 * Content under the limit is returned unchanged. Oversized content is cut at
 * the last line boundary that fits (never splitting a multi-byte character)
 * and followed by a notice pointing readers at the issue comment, when one is
 * known, or the workflow logs otherwise.
 *
 * @throws When `markdown` is not a string or `maxBytes` is not a positive
 *         integer large enough to hold the truncation notice.
 */
export function guardJobSummaryMarkdown(
  markdown: string,
  options: { maxBytes?: number; commentUrl?: string } = {},
): JobSummaryGuardResult {
  if (typeof markdown !== 'string') {
    throw new Error('summary: Job Summary markdown must be a string');
  }
  const maxBytes = options.maxBytes ?? JOB_SUMMARY_MAX_BYTES;
  const originalBytes = Buffer.byteLength(markdown, 'utf8');
  if (originalBytes <= maxBytes) {
    return { markdown, truncated: false, originalBytes };
  }

  const pointer = options.commentUrl
    ? `See the [full results in the issue comment](${options.commentUrl}).`
    : 'See the workflow logs for full details.';
  const notice = `\n\n${JOB_SUMMARY_TRUNCATED_MARKER}\n> ⚠️ Job Summary truncated (${originalBytes} bytes exceeds the ${maxBytes}-byte limit). ${pointer}\n`;
  const budget = maxBytes - Buffer.byteLength(notice, 'utf8');
  if (!Number.isInteger(maxBytes) || budget <= 0) {
    throw new Error(`summary: maxBytes (${maxBytes}) is too small to hold the truncation notice`);
  }

  // Cut on a byte budget, then drop any partial trailing character and line.
  let head = Buffer.from(markdown, 'utf8').subarray(0, budget).toString('utf8');
  if (head.endsWith('�')) head = head.slice(0, -1);
  const lastNewline = head.lastIndexOf('\n');
  if (lastNewline > 0) head = head.slice(0, lastNewline);

  return { markdown: head + notice, truncated: true, originalBytes };
}

/**
 * Minimal report shape consumed by the Job Summary renderer. Kept structural
 * so metrics.ts can use this helper without creating a runtime import cycle.
 */
export interface JobSummaryLedgerFreshness {
  status: 'ok' | 'stale' | 'unknown';
  lagSeconds: number | null;
  latestLedger: number | null;
  message: string;
}

export interface JobSummaryReportLike {
  latencyMs: number | null;
  failureCodes: number[];
  totalRuns: number;
  totalErrors: number;
  jsonArtifact: string;
  /** Job-level outcome (Issue #899), rendered as its own row when present. */
  jobOutcome?: string;
  /** Ledger freshness check outcome (Issue #1078), rendered when enabled. */
  ledgerFreshness?: JobSummaryLedgerFreshness;
}

/**
 * Render the metrics report in priority order before applying the byte guard.
 * The overview is always retained; the JSON artifact is lower priority and is
 * removed before failure-code detail when the configured budget is tight.
 */
export function formatJobSummaryMarkdown(
  report: JobSummaryReportLike,
  options: { maxBytes?: number; emojiFree?: boolean } = {},
): JobSummaryGuardResult {
  const result = formatJobSummaryMarkdownRaw(report, options);
  return options.emojiFree ? { ...result, markdown: stripEmoji(result.markdown) } : result;
}

function formatJobSummaryMarkdownRaw(
  report: JobSummaryReportLike,
  options: { maxBytes?: number } = {},
): JobSummaryGuardResult {
  if (!report || typeof report !== 'object') {
    throw new Error('summary: Job Summary report must be an object');
  }
  if (!Array.isArray(report.failureCodes)) {
    throw new Error('summary: Job Summary failureCodes must be an array');
  }

  const freshnessRow = report.ledgerFreshness
    ? [
        `| Ledger freshness | ${report.ledgerFreshness.status}` +
          (report.ledgerFreshness.lagSeconds !== null
            ? ` (lag: ${report.ledgerFreshness.lagSeconds.toFixed(1)}s`
            : ' (lag: _unknown_') +
          (report.ledgerFreshness.latestLedger !== null
            ? `, ledger #${report.ledgerFreshness.latestLedger})`
            : ')') +
          ' |',
      ]
    : [];
  const overview = [
    '## TrustBridge Metrics',
    '',
    '| Metric | Value |',
    '| --- | --- |',
    `| Total runs | ${report.totalRuns} |`,
    `| Total errors | ${report.totalErrors} |`,
    `| Average latency | ${report.latencyMs === null ? '_none recorded_' : `${report.latencyMs.toFixed(1)} ms`} |`,
    ...(report.jobOutcome ? [`| Job outcome | ${report.jobOutcome} |`] : []),
    ...freshnessRow,
  ];
  const failureCodes = report.failureCodes.length > 0
    ? [`| Failure codes | ${report.failureCodes.map((code) => `HTTP ${code}`).join(', ')} |`]
    : ['| Failure codes | _none_ |'];
  const artifact = [
    '',
    '<details>',
    '<summary>Metrics JSON artifact</summary>',
    '',
    '```json',
    report.jsonArtifact,
    '```',
    '</details>',
  ];

  const maxBytes = options.maxBytes ?? JOB_SUMMARY_MAX_BYTES;
  const full = [...overview, ...failureCodes, ...artifact].join('\n') + '\n';
  if (Buffer.byteLength(full, 'utf8') <= maxBytes) {
    return { markdown: full, truncated: false, originalBytes: Buffer.byteLength(full, 'utf8') };
  }

  // Drop the verbose artifact first, then retain only the compact overview.
  // Dropping the artifact is itself a truncation: flag it and say where the
  // full data is, so readers never mistake the compact view for the whole.
  const fullBytes = Buffer.byteLength(full, 'utf8');
  const compact = [...overview, ...failureCodes].join('\n') + '\n';
  const notice = `\n${JOB_SUMMARY_TRUNCATED_MARKER}\n> ⚠️ Metrics JSON artifact omitted (${fullBytes} bytes exceeds the ${maxBytes}-byte limit). See the workflow logs for full details.\n`;
  const withNotice = compact + notice;
  if (Buffer.byteLength(withNotice, 'utf8') <= maxBytes) {
    return { markdown: withNotice, truncated: true, originalBytes: fullBytes };
  }
  const guarded = guardJobSummaryMarkdown(compact, { maxBytes });
  return { ...guarded, truncated: true, originalBytes: fullBytes };
}
