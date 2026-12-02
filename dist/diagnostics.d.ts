/**
 * Expert-mode diagnostics block for TrustBridge issue comments (Issue #102).
 *
 * When `debug_mode: true` (or the forthcoming `expert_mode: true`) is set,
 * a clearly-separated diagnostics section is appended to the issue comment
 * after the normal contributor-facing content. The contributor-facing section
 * is never modified or cluttered by this addition.
 *
 * ## What the diagnostics block contains
 * - Horizon status code and round-trip latency
 * - Normalized resolved inputs (redacted — no raw secrets)
 * - Check-level detail rows showing each assertion, its pass/fail state, and
 *   the underlying data value that drove the decision
 * - Error messages from failed Horizon calls (redacted)
 *
 * ## Security guarantees
 * - `github_token`, `webhook_secret`, and any other secret-classified fields
 *   are **never** included. The secret-field block-list mirrors the one in
 *   `src/configReader.ts`.
 * - Stellar addresses are redacted via `redactStellarAddress` (first-4/last-4).
 * - Horizon URLs are redacted via `redactHorizonUrl`.
 * - Free-form error messages are scanned with `redactString` before inclusion.
 */
export interface DiagnosticsInputSnapshot {
    horizonUrl: string;
    horizonUrlFallback?: string;
    assetCode: string;
    assetIssuer: string;
    minXlmReserve: string | number;
    horizonTimeoutMs: number;
    useCache: boolean;
    cacheTtlMs?: number;
    allowCrossNetworkFallback: boolean;
    debugMode: boolean;
    /** Any additional resolved scalar inputs to surface. */
    [key: string]: unknown;
}
export interface DiagnosticsRunInfo {
    /** HTTP status code returned by Horizon (undefined when cached or not reached). */
    horizonStatusCode?: number;
    /** Round-trip latency to Horizon in milliseconds. */
    horizonLatencyMs?: number;
    /** Primary Horizon error message, if any (will be redacted). */
    horizonError?: string;
    /** Whether the result was served from the in-memory cache. */
    fromCache?: boolean;
    /** Whether the fallback URL was used for this request. */
    usedFallback?: boolean;
    /** Number of retry attempts made before a final response. */
    retryCount?: number;
}
export interface DiagnosticsConfig {
    /**
     * Per-run correlation id (Issue #904). When set, rendered as the first row
     * of the diagnostics block so support can match the comment to the run log.
     */
    correlationId?: string;
    /** Resolved action inputs snapshot. */
    inputs: DiagnosticsInputSnapshot;
    /** Runtime information about the Horizon request. */
    runInfo?: DiagnosticsRunInfo;
    /** Whether to include the full normalized-inputs table (default true). */
    showInputs?: boolean;
    /** Optional sponsorship info for chain analysis. */
    sponsorshipInfo?: {
        numSponsoring: number;
        numSponsored: number;
    };
    /** Optional reserve requirement for sponsorship breakdown. */
    reserveRequirement?: {
        protocolMinimum: number;
        configuredFloor: number;
        required: number;
        actual: number;
        met: boolean;
        subentryCount: number;
    };
}
/**
 * Environment variable a caller can set to propagate an existing correlation
 * id into this run (e.g. a reusable workflow fanning out to several jobs).
 */
export declare const CORRELATION_ID_ENV = "TRUSTBRIDGE_CORRELATION_ID";
/** Prefix of every generated correlation id. */
export declare const CORRELATION_ID_PREFIX = "tb-";
/** Minimum / maximum accepted correlation id length. */
export declare const CORRELATION_ID_MIN_LENGTH = 8;
export declare const CORRELATION_ID_MAX_LENGTH = 64;
/** Stable reason code logged when a propagated correlation id is rejected. */
export declare const CORRELATION_ID_INVALID_REASON_CODE = "CORRELATION_ID_INVALID";
/** Hidden comment marker prefix carrying the correlation id. */
export declare const CORRELATION_ID_MARKER_PREFIX = "<!-- trustbridge-action:correlation-id:";
/**
 * Generate a fresh correlation id: `tb-` followed by 16 random hex chars.
 * Random (not derived from tokens, addresses or run metadata) so it can be
 * quoted publicly without leaking anything.
 */
export declare function generateCorrelationId(): string;
/**
 * Validate a correlation id. Returns `undefined` when valid, otherwise a
 * stable human-readable reason. A value is rejected when it is empty,
 * shorter than {@link CORRELATION_ID_MIN_LENGTH} or longer than
 * {@link CORRELATION_ID_MAX_LENGTH}, uses characters outside
 * `[A-Za-z0-9._-]`, or would be altered by the log redaction policy
 * (i.e. it looks like a token, secret, or Stellar address).
 */
export declare function validateCorrelationId(value: unknown): string | undefined;
/** True when `value` is an acceptable correlation id. */
export declare function isValidCorrelationId(value: unknown): value is string;
/** Result of {@link initCorrelationId}. */
export interface CorrelationIdInit {
    correlationId: string;
    /** Where the id came from. */
    source: 'env' | 'generated';
    /** Set when a propagated id was present but rejected (it is never echoed). */
    rejectedReason?: string;
}
/**
 * Resolve this run's correlation id and propagate it to the logger so every
 * structured log line carries `correlation_id` (Issue #904).
 *
 * A valid `TRUSTBRIDGE_CORRELATION_ID` is reused; a missing value yields a
 * freshly generated id; a malformed value is **not** used or echoed — a new
 * id is generated and `rejectedReason` explains why. Idempotent: repeated
 * calls in the same process return the same id until
 * {@link resetCorrelationId} is called.
 */
export declare function initCorrelationId(env?: Record<string, string | undefined>): CorrelationIdInit;
/** The current run's correlation id, or `undefined` before {@link initCorrelationId}. */
export declare function getCorrelationId(): string | undefined;
/** Forget the current correlation id (tests / a new run in the same process). */
export declare function resetCorrelationId(): void;
/**
 * Hidden marker embedding the correlation id in a comment body, so support
 * tooling can grep it even when the visible footer is not rendered.
 * Returns an empty string for an invalid id.
 */
export declare function formatCorrelationMarker(correlationId: string | undefined): string;
/** Extract a correlation id from a comment body's hidden marker, if present. */
export declare function parseCorrelationMarker(body: string | undefined): string | undefined;
/**
 * Visible comment footer line quoting the correlation id. Returns an empty
 * string for an invalid id so callers can append unconditionally.
 */
export declare function formatCorrelationFooter(correlationId: string | undefined): string;
/**
 * Build a redacted, safe-to-log copy of the inputs snapshot.
 * Secret-classified fields are replaced with `***`.
 * Address and URL fields are redacted using the standard policy.
 */
export declare function buildSafeInputsSnapshot(inputs: DiagnosticsInputSnapshot): Record<string, unknown>;
declare const DIAGNOSTICS_OPEN_MARKER = "<!-- trustbridge-action:diagnostics-start -->";
declare const DIAGNOSTICS_CLOSE_MARKER = "<!-- trustbridge-action:diagnostics-end -->";
export { DIAGNOSTICS_OPEN_MARKER, DIAGNOSTICS_CLOSE_MARKER };
/**
 * Build the expert diagnostics collapsible Markdown block.
 *
 * Returns an empty string when neither `inputs` nor `runInfo` has meaningful
 * content, so callers can append unconditionally.
 */
export declare function buildDiagnosticsBlock(config: DiagnosticsConfig): string;
export interface SponsorshipDiagnostics {
    numSponsoring: number;
    numSponsored: number;
    subentryCount: number;
    netSponsorshipEffect: number;
    protocolMinimum: number;
    configuredFloor: number;
    finalRequired: number;
    actualBalance: number;
    meetsRequirement: boolean;
}
/**
 * Build a sponsorship-specific diagnostics section for accounts with
 * non-zero sponsorship counts. This provides visibility into how nested
 * sponsorship chains affect reserve requirements without modifying the
 * contributor-facing sections.
 */
export declare function buildSponsorshipDiagnostics(sponsorshipInfo?: {
    numSponsoring: number;
    numSponsored: number;
}, reserveRequirement?: {
    protocolMinimum: number;
    configuredFloor: number;
    required: number;
    actual: number;
    met: boolean;
    subentryCount: number;
}): string;
/** Default cap on the finished zip, in bytes. */
export declare const DIAGNOSTICS_ZIP_DEFAULT_MAX_BYTES: number;
/** Smallest cap that can hold the mandatory `manifest.json` + `inputs.json`. */
export declare const DIAGNOSTICS_ZIP_MIN_BYTES: number;
/** Hard ceiling for the cap, so a typo cannot ask for an unbounded artifact. */
export declare const DIAGNOSTICS_ZIP_MAX_BYTES_CEILING: number;
/** Any single bundled text file is truncated to this many bytes. */
export declare const DIAGNOSTICS_ZIP_MAX_ENTRY_BYTES: number;
export declare const DIAGNOSTICS_ZIP_MANIFEST_SCHEMA = "trustbridge.diagnostics.bundle/v1";
/**
 * Stable, documented outcome codes (docs/TROUBLESHOOTING.md#diagnostics-bundle).
 * Surfaced as the `diagnostics_zip_status` output.
 */
export declare const DIAGNOSTICS_ZIP_REASONS: {
    readonly written: "written";
    readonly unchanged: "unchanged";
    readonly disabled: "disabled";
    readonly invalidPath: "invalid_path";
    readonly invalidMaxBytes: "invalid_max_bytes";
    readonly tooLarge: "too_large";
    readonly writeFailed: "write_failed";
};
export type DiagnosticsZipReason = (typeof DIAGNOSTICS_ZIP_REASONS)[keyof typeof DIAGNOSTICS_ZIP_REASONS];
export declare class DiagnosticsZipError extends Error {
    readonly reason: DiagnosticsZipReason;
    constructor(reason: DiagnosticsZipReason, message: string);
}
export interface DiagnosticsZipExtraFile {
    /** File name inside `extra/` (letters, digits, `.`, `_`, `-`; max 64 chars). */
    name: string;
    content: string;
}
export interface DiagnosticsZipOptions {
    config: DiagnosticsConfig;
    /** Destination, relative to the workspace (or absolute inside it). Must end in `.zip`. */
    outputPath: string;
    /** Size cap for the finished archive. Defaults to {@link DIAGNOSTICS_ZIP_DEFAULT_MAX_BYTES}. */
    maxBytes?: number;
    /** Workspace root the output must stay inside. Defaults to `GITHUB_WORKSPACE`, then `cwd`. */
    workspaceRoot?: string;
    /** Extra text files (for example a log tail); redacted and size-capped like everything else. */
    extraFiles?: DiagnosticsZipExtraFile[];
    /** Recorded in the manifest. Omit for a fully reproducible archive. */
    now?: Date;
    actionVersion?: string;
}
export interface DiagnosticsZipResult {
    status: 'written' | 'unchanged' | 'skipped' | 'failed';
    reason: DiagnosticsZipReason;
    /** Absolute path of the archive when one exists after this call. */
    path?: string;
    bytes?: number;
    /** Names of the files inside the archive. */
    entries?: string[];
    /** Names dropped to stay under the cap. */
    omitted?: string[];
    /** Actionable, already-redacted message. */
    message: string;
}
/** Defence in depth on top of `redactString`: seeds and common token shapes. */
export declare function redactBundleText(value: string): string;
/** Lines longer than this are cut before the (backtracking) `redactString` pass. */
export declare const DIAGNOSTICS_ZIP_MAX_LINE_CHARS = 1024;
/** Parse the `diagnostics_zip_max_bytes` input. Empty means the default. */
export declare function parseDiagnosticsZipMaxBytes(raw: string | undefined): {
    ok: true;
    value: number;
} | {
    ok: false;
    message: string;
};
export declare function crc32(data: Uint8Array): number;
export interface ZipEntry {
    name: string;
    data: Buffer;
}
/** Build a zip archive in memory. Entries are written sorted by name. */
export declare function buildZip(entries: ZipEntry[]): Buffer;
/**
 * Assemble the bundle in memory. Throws {@link DiagnosticsZipError} with
 * reason `too_large` when even the mandatory files cannot fit under `maxBytes`.
 */
export declare function buildDiagnosticsZip(options: DiagnosticsZipOptions): {
    zip: Buffer;
    entries: string[];
    omitted: string[];
};
/** Resolve and validate the destination. Throws `invalid_path` with an actionable message. */
export declare function resolveDiagnosticsZipPath(outputPath: string, workspaceRoot?: string): string;
/**
 * Write the diagnostics bundle. Never throws: failures come back as
 * `status: 'failed'` with a stable `reason` and an actionable message, so the
 * caller can warn without affecting the validation verdict.
 *
 * The archive is written to a temporary file and renamed into place, so an
 * interrupted run never leaves a truncated zip. When the existing file is
 * already byte-identical the call is a no-op (`unchanged`).
 */
export declare function writeDiagnosticsZip(options: DiagnosticsZipOptions): DiagnosticsZipResult;
/**
 * Render captured plugin stderr (Issue #954) as a Markdown diagnostics
 * section. Captures arrive already capped and redacted by
 * `captureStderr` in `src/pluginRunner.ts`; this only formats them, and
 * returns an empty string when no plugin wrote to stderr.
 */
export declare function buildPluginStderrDiagnostics(captures: ReadonlyArray<{
    pluginId: string;
    text: string;
    totalBytes: number;
    truncated: boolean;
}>): string;
