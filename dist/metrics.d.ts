/**
 * Metrics collection for monitoring action performance and behavior.
 *
 * Wave #27 additions:
 *   - `JobSummaryRow` / `JobSummarySection` types for structured summary output
 *   - `MetricsCollector.buildJobSummary()` — produce a machine-readable
 *     `JobSummaryReport` from the current metrics state
 *   - `writeJobSummary()` — write the summary to GitHub Actions Job Summary
 *     via `@actions/core`; no-ops outside a GitHub Actions context
 */
export interface MetricPoint {
    name: string;
    value: number;
    unit: string;
    timestamp: number;
    tags?: Record<string, string>;
}
/**
 * Tag key that flags a metric as carrying a Soroban contract ("C-address").
 * Metrics tagged this way are validated against the contract address
 * policy before being recorded, so a malformed or malicious value never
 * makes it into the JSON metrics artifact (see toJSON()).
 */
export declare const CONTRACT_ADDRESS_TAG_KEY = "contractAddress";
/**
 * Derive a bounded, non-reversible metric label for a Stellar address
 * (`G...`/`C...`/`M...`).
 *
 * Tagging a metric with a raw address turns every distinct account into its
 * own Prometheus series (unbounded cardinality) and leaks the address itself
 * into any scraper or JSON artifact that reads the metric — see
 * docs/ARCHITECTURE.md#metrics-label-cardinality-and-pii-policy. Hashing
 * collapses the tag to a fixed-width token that is still useful for
 * correlating repeated runs against the *same* address without exposing or
 * bounding on the raw value.
 */
export declare function hashAddressForMetrics(address: string): string;
/**
 * Outcome categories for an Octokit API call.
 *
 * - `success`      — HTTP 2xx; operation completed normally.
 * - `auth_error`   — HTTP 401/403; token invalid or missing `issues: write`.
 * - `not_found`    — HTTP 404; issue/repo not found or token lacks read access.
 * - `rate_limited` — HTTP 429 or 403 with rate-limit headers.
 * - `server_error` — HTTP 5xx; transient GitHub infrastructure failure.
 * - `network_error`— Fetch / DNS / TLS failure before a response arrived.
 * - `unknown`      — Any other non-2xx code.
 */
export type OctokitOutcome = 'success' | 'auth_error' | 'not_found' | 'rate_limited' | 'server_error' | 'network_error' | 'unknown';
/**
 * A single recorded Octokit operation — the raw data that feeds both the
 * in-memory metrics store and the JSON artifact.
 */
export interface OctokitOperationRecord {
    /** Logical name of the operation, e.g. `"issues.createComment"`. */
    operation: string;
    /** HTTP status code returned by the GitHub API, or 0 for network errors. */
    statusCode: number;
    /** Wall-clock milliseconds from call start to response (or error). */
    latencyMs: number;
    /** Classified outcome for dashboards and payout automation. */
    outcome: OctokitOutcome;
    /** Number of retries attempted before this result (0 = first attempt succeeded). */
    retries: number;
    /** ISO-8601 timestamp of when the call was initiated. */
    startedAt: string;
    /** Optional human-readable error message on non-success outcomes. */
    errorMessage?: string;
}
/**
 * Classify an HTTP status code into an `OctokitOutcome`.
 */
export declare function classifyOctokitStatus(statusCode: number, headers?: Record<string, string | undefined>): OctokitOutcome;
/**
 * Summary exported in the JSON artifact and available to downstream jobs.
 */
export interface OctokitMetricsSummary {
    totalCalls: number;
    successCount: number;
    failureCount: number;
    totalLatencyMs: number;
    averageLatencyMs: number;
    totalRetries: number;
    outcomeBreakdown: Record<OctokitOutcome, number>;
    operations: OctokitOperationRecord[];
}
/**
 * Instruments GitHub API (Octokit) calls for Wave #37.
 *
 * Usage:
 * ```ts
 * const octokitMetrics = new OctokitMetrics();
 * const result = await octokitMetrics.track('issues.createComment', () =>
 *   octokit.rest.issues.createComment({ ... })
 * );
 * ```
 *
 * After the run, `toJSON()` returns a structured artifact ready for upload
 * with `actions/upload-artifact` or inline debug output.
 */
export declare class OctokitMetrics {
    private records;
    /**
     * Wrap an Octokit call with latency and outcome tracking.
     *
     * @param operation  Logical name, e.g. `"issues.createComment"`.
     * @param fn         The async Octokit call to execute.
     * @param retries    Number of retries already attempted before this call.
     *                   Pass the retry count from your retry loop; defaults to 0.
     */
    track<T extends {
        status: number;
        headers?: Record<string, string>;
    }>(operation: string, fn: () => Promise<T>, retries?: number): Promise<T>;
    /**
     * Record a pre-resolved outcome directly (e.g. from a catch block where
     * the Octokit call already resolved but the caller handled the error).
     */
    record(record: OctokitOperationRecord): void;
    /**
     * Build the summary object used for both in-memory inspection and JSON export.
     */
    getSummary(): OctokitMetricsSummary;
    /**
     * Export the Octokit metrics as a JSON artifact string.
     * Safe to pass directly to `core.debug()` or write to a file for
     * `actions/upload-artifact`.
     */
    toJSON(): string;
    /**
     * Return how many operations have been recorded.
     */
    get size(): number;
    /**
     * Clear all recorded operations.
     */
    reset(): void;
}
export interface TimingBreakdown {
    input_parse_ms: number;
    horizon_fetch_ms: number;
    checks_ms: number;
    comment_post_ms: number;
    total_ms: number;
}
/**
 * Overall outcome of one Action job. Exactly one is recorded per job:
 *   - `pass`    — validation ran and every check passed (`ready = true`)
 *   - `fail`    — validation ran and at least one check failed, or the run
 *                 aborted with an error before a verdict
 *   - `skipped` — validation was intentionally not run (milestone gate)
 */
export declare const JOB_OUTCOMES: readonly ["pass", "fail", "skipped"];
export type JobOutcome = (typeof JOB_OUTCOMES)[number];
/**
 * Bounded set of check kinds used as the `check` label on
 * `check_skipped`. Check labels embed the operator-supplied asset code, so
 * they are never used as labels directly; anything unrecognised is `other`.
 */
export declare const CHECK_KINDS: readonly ["horizon_available", "account_funded", "trustline", "xlm_reserve", "asset_balance", "trustline_limit", "clawback", "home_domain", "other"];
export type CheckKind = (typeof CHECK_KINDS)[number];
/** In-process counter name for a job outcome, e.g. `job_outcome_pass`. */
export declare function jobOutcomeCounterName(outcome: JobOutcome): string;
/** In-process counter name for a skipped check kind, e.g. `check_skipped_trustline`. */
export declare function checkSkippedCounterName(kind: CheckKind): string;
/**
 * Prometheus names for the job outcome metrics, as documented in
 * docs/ARCHITECTURE.md#job-outcome-counters. Exporters that turn the JSON
 * artifact into Prometheus series must use exactly these names and labels.
 */
export declare const JOB_OUTCOME_PROMETHEUS_METRICS: Readonly<{
    /** Counter, label `outcome` ∈ JOB_OUTCOMES. Sums to 1 per job. */
    jobOutcome: "trustbridge_job_outcome_total";
    /** Counter, label `check` ∈ CHECK_KINDS. */
    checkSkipped: "trustbridge_check_skipped_total";
}>;
/** Result of `MetricsCollector.recordJobOutcome()`. */
export interface JobOutcomeRecord {
    outcome: JobOutcome;
    /** Skipped-check counts keyed by kind; kinds with zero skips are omitted. */
    skippedChecks: Partial<Record<CheckKind, number>>;
}
export declare class MetricsCollector {
    private metrics;
    private counters;
    private timers;
    private jobOutcome;
    /**
     * Per-run correlation id (Issue #904). Kept as a top-level field of the
     * summary — never as a metric tag — so it cannot become an unbounded
     * label series.
     */
    private correlationId;
    /** Attach the per-run correlation id to the metrics summary (Issue #904). */
    setCorrelationId(id: string | undefined): void;
    /** The correlation id attached via {@link setCorrelationId}, if any. */
    getCorrelationId(): string | undefined;
    /**
     * Record a numeric metric. A `contractAddress` tag is rejected outright:
     * callers must go through `recordContractMetric()`, which validates the
     * address and replaces it with a bounded hash before it ever reaches a
     * tag value (see docs/ARCHITECTURE.md#metrics-label-cardinality-and-pii-policy).
     */
    recordMetric(name: string, value: number, unit?: string, tags?: Record<string, string>): void;
    /**
     * Convenience wrapper for recording a metric correlated with a Soroban
     * contract address. The address is validated against the C-address policy
     * (an invalid address throws, same as before), but only its bounded hash
     * — never the raw address — is stored as the `contractAddress` tag, so the
     * metric cannot become an unbounded, PII-carrying label series.
     */
    recordContractMetric(name: string, value: number, contractAddress: string, unit?: string, extraTags?: Record<string, string>): void;
    /**
     * Increment a counter.
     */
    incrementCounter(name: string, amount?: number): void;
    /**
     * Get counter value.
     */
    getCounter(name: string): number;
    /**
     * Start a timer.
     */
    startTimer(name: string): void;
    /**
     * Stop a timer and record the elapsed time.
     */
    stopTimer(name: string, unit?: string): number | null;
    /**
     * Get a timing breakdown of execution phases in milliseconds (Issue #93).
     */
    getTimingBreakdown(): TimingBreakdown;
    /**
     * Get a single timer value by name (e.g., 'input_parse' → milliseconds).
     * Returns 0 if timer was never started or stopped.
     */
    getTimerValue(name: string): number;
    /**
     * Get a summary of all recorded metrics.
     */
    getSummary(): {
        metrics: MetricPoint[];
        counters: Record<string, number>;
        totalMetrics: number;
        correlationId?: string;
    };
    /**
     * Export metrics in JSON format.
     */
    toJSON(): string;
    /**
     * Clear all metrics.
     */
    reset(): void;
    /**
     * Record the job-level outcome (Issue #899).
     *
     * Outcomes are mutually exclusive: the first call wins and later calls are
     * ignored (returning the already-recorded outcome), so an error handler
     * that runs after a verdict cannot double-count a job as both `pass` and
     * `fail`. `skippedCheckKinds` is only counted on the winning call.
     *
     * @throws When `outcome` is not one of {@link JOB_OUTCOMES}.
     */
    recordJobOutcome(outcome: JobOutcome, skippedCheckKinds?: readonly CheckKind[]): JobOutcomeRecord;
    /**
     * Forget the recorded job outcome so a new job can record one. Called at
     * the start of `run()`; counters already incremented are kept.
     */
    resetJobOutcome(): void;
    /** The recorded job outcome, or `undefined` before `recordJobOutcome()`. */
    getJobOutcome(): JobOutcomeRecord | undefined;
    /**
     * Record campaign preset metric.
     */
    recordPresetMetric(presetId: string, network: string): void;
    /**
     * Get average value for a metric.
     */
    getAverageMetric(name: string): number | null;
    /**
     * Build a structured Job Summary report from current metrics state.
     *
     * The report contains:
     *   - `latencyMs`     – average duration of any `*_duration` metrics (ms)
     *   - `failureCodes`  – unique HTTP status codes recorded via
     *                       `recordMetric('horizon_error', code, 'http_status')`
     *   - `totalRuns`     – value of the `runs` counter
     *   - `totalErrors`   – value of the `errors` counter
     *   - `jsonArtifact`  – the full `getSummary()` payload serialised as JSON
     *                       (tags stripped — no contract addresses)
     *
     * Safe to call at any time; never throws.
     */
    buildJobSummary(horizonHistogram?: HorizonLatencyHistogram): JobSummaryReport;
}
/**
 * Structured report produced by `MetricsCollector.buildJobSummary()`.
 */
export interface JobSummaryReport {
    /** Average latency across all `*_duration` metrics, or null if none recorded. */
    latencyMs: number | null;
    /** Unique HTTP failure codes recorded as `horizon_error` metrics. */
    failureCodes: number[];
    /** Value of the `runs` counter (how many account checks were attempted). */
    totalRuns: number;
    /** Value of the `errors` counter (how many runs ended in an error state). */
    totalErrors: number;
    /** Sanitised JSON artifact — no tags, no contract addresses. */
    jsonArtifact: string;
    /**
     * Bucketed Horizon fetch latency histogram, labelled by endpoint kind
     * (`primary` / `fallback`). Present when a `HorizonLatencyHistogram` was
     * passed to `buildJobSummary()`; `undefined` otherwise.
     */
    horizonFetchLatencyHistogram?: HorizonLatencyHistogramSnapshot;
    /**
     * Job-level outcome recorded via `recordJobOutcome()` (Issue #899);
     * `undefined` when none was recorded yet.
     */
    jobOutcome?: JobOutcome;
    /** Ledger freshness probe outcome (Issue #1078); set by the caller when the guard ran. */
    ledgerFreshness?: {
        status: 'ok' | 'stale' | 'unknown';
        lagSeconds: number | null;
        blocked: boolean;
    };
}
/**
 * Write a `JobSummaryReport` to the GitHub Actions Job Summary markdown
 * table using `core.summary`.
 *
 * No-ops (safe to call) when `GITHUB_STEP_SUMMARY` is not set, which is
 * always the case in local development and test environments.
 *
 * The output is intentionally human-readable so maintainers can inspect
 * the Job Summary tab in GitHub Actions for latency and failure-code trends
 * across Wave runs without reading raw log output.
 *
 * @param report   The report to render, typically from `MetricsCollector.buildJobSummary()`.
 * @param runLabel Optional label for the run (e.g. the Stellar address prefix, wave issue
 *                 number) — must not contain raw addresses; callers should redact before passing.
 */
export declare function writeJobSummary(report: JobSummaryReport, runLabel?: string): Promise<void>;
/**
 * Fixed bucket upper-bounds (ms) for the Horizon fetch latency histogram.
 * Chosen to cover the typical Horizon response-time distribution:
 * fast cache-warm hits (<50 ms), normal responses (50–500 ms), slow/retried
 * responses (500 ms–5 s), and pathological cases (>5 s).
 */
export declare const LATENCY_BUCKETS_MS: readonly [50, 100, 250, 500, 1000, 2500, 5000, number];
export type LatencyBucketMs = (typeof LATENCY_BUCKETS_MS)[number];
/**
 * Aggregated stats for one endpoint kind (`primary` or `fallback`).
 */
export interface LatencyStats {
    count: number;
    totalMs: number;
    minMs: number;
    maxMs: number;
    /** Average latency in ms, or 0 when count is 0. */
    avgMs: number;
    /** Histogram bucket counts keyed by upper-bound label (e.g. `"<=250ms"`). */
    buckets: Record<string, number>;
}
/**
 * Full histogram export shape included in the metrics JSON artifact.
 * Tags carry only the endpoint kind (`primary` / `fallback`) — never raw
 * Stellar addresses or full Horizon URLs.
 */
export interface HorizonLatencyHistogramSnapshot {
    primary: LatencyStats;
    fallback: LatencyStats;
}
/**
 * Collects bucketed Horizon fetch latency samples, labelled by endpoint kind
 * (`primary` vs `fallback`). Privacy-safe: no raw addresses or full URLs are
 * stored — only the endpoint kind tag and the numeric latency value.
 *
 * Usage (called from `horizon.ts` after each fetch attempt):
 * ```ts
 * globalHorizonHistogram.record('primary', latencyMs);
 * ```
 *
 * Export via `toSnapshot()` for inclusion in the metrics JSON artifact.
 */
export declare class HorizonLatencyHistogram {
    private samples;
    /**
     * Record a single latency observation for the given endpoint kind.
     * @param endpointKind  `'primary'` or `'fallback'`
     * @param latencyMs     Wall-clock milliseconds for the fetch attempt
     */
    record(endpointKind: 'primary' | 'fallback', latencyMs: number): void;
    private buildStats;
    /**
     * Export a privacy-safe snapshot for the metrics JSON artifact.
     * Contains only aggregated stats and bucket counts — no raw addresses.
     */
    toSnapshot(): HorizonLatencyHistogramSnapshot;
    /** Total number of recorded samples across all endpoint kinds. */
    get totalSamples(): number;
    /** Reset all recorded samples. */
    reset(): void;
}
/**
 * Issue #956 — bounded outcome labels for the per-address check latency
 * histogram. The address itself is NEVER a label: every observation is
 * aggregated under one of these fixed outcomes so cardinality is constant
 * regardless of batch size.
 */
export declare const CHECK_LATENCY_OUTCOMES: readonly ["pass", "fail", "invalid", "error"];
export type CheckLatencyOutcome = (typeof CHECK_LATENCY_OUTCOMES)[number];
/** Snapshot shape of {@link CheckLatencyHistogram}, keyed by outcome. */
export type CheckLatencyHistogramSnapshot = Record<CheckLatencyOutcome, LatencyStats>;
/**
 * Issue #956 — per-address check latency histogram.
 *
 * Records the wall-clock duration of each per-address check (fetch + rule
 * evaluation) into the fixed {@link LATENCY_BUCKETS_MS} buckets. Storage is
 * bounded: only counts, totals, min and max are kept per outcome — no raw
 * samples and no addresses — so memory and label cardinality are O(1).
 *
 * Invalid observations (negative, NaN, non-finite) are rejected and counted
 * under `rejected` instead of skewing the buckets.
 */
export declare class CheckLatencyHistogram {
    private stats;
    private rejectedCount;
    constructor();
    private static emptyStats;
    /**
     * Record one per-address check duration.
     * @returns `true` when recorded, `false` when the input was rejected.
     */
    record(outcome: CheckLatencyOutcome, latencyMs: number): boolean;
    /** Number of observations rejected as malformed. */
    get rejected(): number;
    /** Total accepted observations across all outcomes. */
    get totalSamples(): number;
    /** Deep-copied, address-free snapshot for the metrics JSON artifact. */
    toSnapshot(): CheckLatencyHistogramSnapshot;
    reset(): void;
}
export declare const globalMetrics: MetricsCollector;
/** Global Horizon fetch latency histogram — wired into `fetchAccountOnce` in `horizon.ts`. */
export declare const globalHorizonHistogram: HorizonLatencyHistogram;
/** Issue #956 — global per-address check latency histogram, wired into `batch.ts`. */
export declare const globalCheckLatencyHistogram: CheckLatencyHistogram;
/** Global Octokit metrics instance — wired into `postIssueComment` and label operations. */
export declare const globalOctokitMetrics: OctokitMetrics;
/**
 * Normalize a Horizon URL down to a host label safe for metric tags.
 */
export declare function normalizeMetricHost(url: string): string;
