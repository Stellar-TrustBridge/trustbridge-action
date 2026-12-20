/**
 * Lightweight opt-in OpenTelemetry-compatible tracing for TrustBridge Action.
 * (Issue #299)
 *
 * ## Design goals
 * - Default OFF: zero overhead when tracing is not enabled.
 * - No required SaaS or external collector.
 * - Zero new production dependencies: uses only Node.js built-ins.
 * - PII safe: Stellar addresses are redacted to first-4…last-4 before any
 *   span attribute is recorded or exported.
 * - Compatible with the OTel data model (Span, SpanStatus, Attributes) so
 *   a future upgrade to @opentelemetry/sdk-trace-node is a drop-in swap.
 *
 * ## Enabling tracing
 *
 * Set the environment variable before running the action:
 *
 *   OTEL_TRACES_ENABLED=true   # opt in to trace collection
 *   OTEL_TRACES_EXPORTER=log   # (default) emit spans as core.debug JSON lines
 *   OTEL_TRACES_EXPORTER=console  # emit to process.stdout (local dev)
 *   OTEL_TRACES_EXPORTER=none  # collect but do not export (for tests)
 *
 * All options are case-insensitive for the value.
 *
 * ## Instrumented phases
 *
 * | Phase | Span name |
 * |-------|-----------|
 * | Horizon account fetch | `horizon.fetch_account` |
 * | GitHub issue comment post/update | `github.post_comment` |
 * | Dashboard webhook delivery | `webhook.deliver` |
 * | Full action run | `trustbridge.run` |
 *
 * ## PII redaction
 *
 * - `stellar_address` attributes are masked to `first4…last4`.
 * - `horizon_url` attributes have the path stripped (host only).
 * - `webhook_url` attributes have the path stripped.
 * - `github_token` and `webhook_secret` are NEVER placed in any attribute.
 *
 * ## Exporting to a real collector
 *
 * When `OTEL_EXPORTER_OTLP_ENDPOINT` is set, TrustBridge will attempt to
 * export spans via HTTP/JSON OTLP to that endpoint. The payload follows the
 * OTLP/HTTP JSON format so any standard OpenTelemetry collector can receive
 * it. Requires `OTEL_TRACES_EXPORTER=otlp` as well.
 *
 * Example for a local collector:
 * ```yaml
 * env:
 *   OTEL_TRACES_ENABLED: 'true'
 *   OTEL_TRACES_EXPORTER: 'otlp'
 *   OTEL_EXPORTER_OTLP_ENDPOINT: 'http://localhost:4318'
 * ```
 *
 * See docs/USAGE.md#opentelemetry-tracing for the full guide.
 */

import { resolveOutboundFetch } from './proxy';
import * as core from '@actions/core';
import { redactStellarAddress, redactHorizonUrl, redactString } from './logger';

// ---------------------------------------------------------------------------
// Types — mirror the OTel data model
// ---------------------------------------------------------------------------

/** OTel-compatible span status code. */
export type TraceSpanStatus = 'UNSET' | 'OK' | 'ERROR';

/**
 * A single span record. Mirrors the OpenTelemetry Span data model fields
 * that are relevant to action instrumentation.
 */
export interface TraceSpan {
  /** Span name (e.g. "horizon.fetch_account"). */
  name: string;
  /** Unix timestamp in milliseconds when the span started. */
  startTimeMs: number;
  /** Wall-clock duration of the operation in milliseconds. */
  durationMs: number;
  /** OTel-compatible status. */
  status: TraceSpanStatus;
  /** Structured, PII-safe attributes. */
  attributes: Record<string, string | number | boolean>;
  /** Error message when status is "ERROR", undefined otherwise. */
  error?: string;
  /** Optional parent span name for nesting context. */
  parentName?: string;
}

/** Options for starting a traced operation. */
export interface TraceOptions {
  /** Span name. */
  name: string;
  /** Attributes to attach at span start (must be PII-safe). */
  attributes?: Record<string, string | number | boolean>;
  /** Parent span name for nesting context. */
  parentName?: string;
}

/**
 * Options for tracing a Horizon fetch operation (issue #757).
 * Emits OTel-compatible span attributes for latency and retry counts.
 */
export interface HorizonSpanOptions {
  /** Horizon endpoint URL (path is stripped before recording). */
  horizonUrl: string;
  /** Stellar account being fetched (redacted before recording). */
  accountId?: string;
  /** Number of retry attempts made before the fetch resolved. */
  retryCount?: number;
  /** Parent span name for nesting context. */
  parentName?: string;
}

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

/**
 * In-process sampling state (Issue #967).
 *
 * The default ratio is `1` so pre-existing callers that explicitly enable
 * tracing keep recording every span. `configureTraceSampling()` is called at
 * the start of the Action run with the resolved `trace_sampling_ratio` input;
 * PR runs default to `0` unless the operator opts in explicitly.
 */
let traceSamplingRatio = 1;
let traceSampleSelected = true;

/** Return the resolved sampling ratio for the current run. */
export function getTraceSamplingRatio(): number {
  return traceSamplingRatio;
}

/**
 * Configure sampling for the current run.
 *
 * @param ratio  Value from `resolveTraceSamplingRatio()`; clamped to `[0, 1]`.
 * @param random Injectable random source for deterministic tests. Defaults to
 *               `Math.random`, so `ratio` is a probability of sampling each
 *               Action run (not each span).
 */
export function configureTraceSampling(
  ratio: number,
  random: () => number = Math.random,
): void {
  const safeRatio = Number.isFinite(ratio) && ratio > 0 && ratio <= 1 ? ratio : 0;
  traceSamplingRatio = safeRatio;
  traceSampleSelected = safeRatio >= 1 || (safeRatio > 0 && random() < safeRatio);
}

/** Restore the pre-configuration default (used by tests and repeat runs). */
export function resetTraceSampling(): void {
  traceSamplingRatio = 1;
  traceSampleSelected = true;
}

/**
 * Whether tracing is enabled.
 *
 * Both `OTEL_TRACES_ENABLED` and the sampling decision must be true. The
 * latter is true by default, before the Action wires the input, keeping the
 * historical opt-in behavior intact for direct library callers.
 */
export function isTracingEnabled(): boolean {
  const val = process.env['OTEL_TRACES_ENABLED'] ?? '';
  const enabledByEnv = val.toLowerCase() === 'true' || val === '1';
  return enabledByEnv && traceSampleSelected;
}

/**
 * The configured exporter type.
 * Reads `OTEL_TRACES_EXPORTER` environment variable.
 * Default: 'log' (core.debug).
 */
export type TraceExporterType = 'log' | 'console' | 'none' | 'otlp';

export function getExporterType(): TraceExporterType {
  const val = (process.env['OTEL_TRACES_EXPORTER'] ?? 'log').toLowerCase();
  if (val === 'console') return 'console';
  if (val === 'none') return 'none';
  if (val === 'otlp') return 'otlp';
  return 'log';
}

// ---------------------------------------------------------------------------
// In-process span store
// ---------------------------------------------------------------------------

const _traceSpans: TraceSpan[] = [];

/**
 * Return all recorded trace spans (for testing).
 * Returns a shallow copy so callers cannot mutate the internal store.
 */
export function getTraceSpans(): TraceSpan[] {
  return [..._traceSpans];
}

/**
 * Clear all recorded trace spans.
 * Call at the start of each test or action run.
 */
export function clearTraceSpans(): void {
  _traceSpans.length = 0;
}

/** Internal: record a completed span into the store. */
function storeSpan(span: TraceSpan): void {
  try {
    _traceSpans.push(span);
  } catch {
    // Observability must never break the action.
  }
}

// ---------------------------------------------------------------------------
// PII redaction for span attributes
// ---------------------------------------------------------------------------

/**
 * Redact a span attributes record so no PII escapes into exported spans.
 * - Stellar addresses (G…/C…, 56 chars) → first4…last4.
 * - Horizon / webhook URLs → host only (path stripped).
 * - Token / secret fields → [REDACTED].
 */
export function redactSpanAttributes(
  attrs: Record<string, string | number | boolean>,
): Record<string, string | number | boolean> {
  const safe: Record<string, string | number | boolean> = {};
  const SECRET_KEYS = new Set(['token', 'secret', 'password', 'api_key', 'private_key', 'github_token', 'webhook_secret', 'webhook_secret_previous']);

  for (const [key, value] of Object.entries(attrs)) {
    if (SECRET_KEYS.has(key.toLowerCase())) {
      safe[key] = '[REDACTED]';
      continue;
    }
    if (typeof value === 'string') {
      // Redact embedded Stellar addresses
      let v = value.replace(/\b[GC][A-Z2-7]{55}\b/g, (addr) => redactStellarAddress(addr));
      // Redact Horizon/webhook URL paths (keep scheme + host only)
      if (key.toLowerCase().includes('url')) {
        v = redactHorizonUrl(v);
      }
      safe[key] = v;
    } else {
      safe[key] = value;
    }
  }
  return safe;
}

// ---------------------------------------------------------------------------
// Horizon error recording without payload bodies (Issue #913)
// ---------------------------------------------------------------------------

/** Span name for a single non-2xx Horizon response. */
export const HORIZON_HTTP_ERROR_SPAN_NAME = 'horizon.http_error';

/**
 * The complete, fixed set of attribute keys a `horizon.http_error` span may
 * carry. Response bodies (`detail`, `title`, `type`, `extras`, …) are never
 * among them: Horizon problem documents can echo account data back, so only
 * the status code and request metadata are recorded. Documented in
 * docs/ARCHITECTURE.md#horizon-error-spans.
 */
export const HORIZON_HTTP_ERROR_SPAN_ATTRIBUTES = [
  'horizon.url',
  'http.response.status_code',
  'horizon.status_class',
  'horizon.retryable',
  'horizon.endpoint_kind',
  'horizon.attempt',
  'horizon.latency_ms',
  'error.type',
] as const;

/** Duck-typed HorizonError (horizon.ts and this module each declare one). */
interface HorizonLikeError {
  name: string;
  message: string;
  statusCode: number;
  retryable?: boolean;
}

function isHorizonLikeError(err: unknown): err is HorizonLikeError {
  return (
    err instanceof Error &&
    typeof (err as Partial<HorizonLikeError>).statusCode === 'number'
  );
}

/** Bucket an HTTP status for low-cardinality span attributes. */
export function horizonStatusClass(statusCode: number): '4xx' | '5xx' | 'transport' | 'other' {
  // 0 and 408 are how horizon.ts encodes transport failures and timeouts.
  if (statusCode === 0 || statusCode === 408) return 'transport';
  if (statusCode >= 400 && statusCode < 500) return '4xx';
  if (statusCode >= 500 && statusCode < 600) return '5xx';
  return 'other';
}

/**
 * Body-free span error message (Issue #913).
 *
 * `HorizonError` messages for non-2xx responses embed the Horizon problem
 * `detail`/`title` (`Horizon request failed (400): <detail>`), and the 404
 * message embeds the account id. For any Horizon-like error with an HTTP
 * status >= 400 the span message is therefore rebuilt from the status code
 * alone. Every other error message is passed through `redactString` so
 * addresses, JWTs and secret assignments are masked.
 */
export function safeSpanErrorMessage(err: unknown): string {
  if (isHorizonLikeError(err) && err.statusCode >= 400) {
    return `Horizon request failed (${err.statusCode})`;
  }
  const message = err instanceof Error ? err.message : String(err);
  return redactString(message);
}

/**
 * Error attributes for a Horizon span: status, class, retryability and
 * error type only — never the message or response body.
 */
export function horizonErrorSpanAttributes(
  err: unknown,
): Record<string, string | number | boolean> {
  if (!isHorizonLikeError(err)) {
    return { 'error.type': err instanceof Error ? err.name : 'Error' };
  }
  return {
    'error.type': err.name,
    'http.response.status_code': err.statusCode,
    'horizon.status_class': horizonStatusClass(err.statusCode),
    'horizon.retryable': err.retryable === true,
  };
}

/** Options for {@link recordHorizonHttpError}. */
export interface HorizonHttpErrorSpanOptions {
  /** Horizon base URL (path stripped before recording). */
  horizonUrl: string;
  /** HTTP status of the non-2xx response. */
  statusCode: number;
  /** Whether the status is retryable (429 / 5xx). */
  retryable: boolean;
  /** `primary` (horizon_url) or `fallback`. */
  endpointKind: 'primary' | 'fallback';
  /** Zero-based attempt index. */
  attempt: number;
  /** Latency of this attempt in milliseconds. */
  latencyMs: number;
  /** Parent span name for nesting context. */
  parentName?: string;
}

/**
 * Record one ERROR span for a non-2xx Horizon response (Issue #913).
 *
 * Called once per failed attempt from `fetchOnce` in src/horizon.ts, before
 * the response body is read, so retried 429/5xx attempts are visible as
 * individual spans for Wave latency incidents. The signature deliberately
 * has no body/detail parameter: only the attributes in
 * {@link HORIZON_HTTP_ERROR_SPAN_ATTRIBUTES} are recorded.
 *
 * No-op when tracing is disabled. Never throws.
 */
export function recordHorizonHttpError(opts: HorizonHttpErrorSpanOptions): void {
  if (!isTracingEnabled()) return;
  try {
    const latencyMs = Number.isFinite(opts.latencyMs) ? Math.max(0, Math.round(opts.latencyMs)) : 0;
    const attributes: Record<string, string | number | boolean> = {
      'horizon.url': opts.horizonUrl,
      'http.response.status_code': opts.statusCode,
      'horizon.status_class': horizonStatusClass(opts.statusCode),
      'horizon.retryable': opts.retryable,
      'horizon.endpoint_kind': opts.endpointKind,
      'horizon.attempt': opts.attempt,
      'horizon.latency_ms': latencyMs,
      'error.type': 'HorizonError',
    };
    const span: TraceSpan = {
      name: HORIZON_HTTP_ERROR_SPAN_NAME,
      startTimeMs: Date.now() - latencyMs,
      durationMs: latencyMs,
      status: 'ERROR',
      attributes: redactSpanAttributes(attributes),
      error: `Horizon request failed (${opts.statusCode})`,
      parentName: opts.parentName,
    };
    storeSpan(span);
    exportSpan(span);
  } catch {
    // Observability must never break the action.
  }
}

// ---------------------------------------------------------------------------
// Span recording
// ---------------------------------------------------------------------------

/**
 * Execute an async operation within a named trace span.
 *
 * When tracing is disabled, `fn` is called directly with zero overhead.
 * When enabled, the span is recorded and exported after `fn` completes.
 *
 * @param opts  Span options (name, attributes, parentName).
 * @param fn    The async operation to trace.
 * @returns     The resolved value from `fn`.
 */
export async function withSpan<T>(
  opts: TraceOptions,
  fn: () => Promise<T>,
): Promise<T> {
  if (!isTracingEnabled()) {
    return fn();
  }

  const startTimeMs = Date.now();
  let status: TraceSpanStatus = 'OK';
  let error: string | undefined;

  try {
    const result = await fn();
    return result;
  } catch (err) {
    status = 'ERROR';
    error = safeSpanErrorMessage(err);
    throw err;
  } finally {
    const durationMs = Date.now() - startTimeMs;
    const safeAttrs = redactSpanAttributes(opts.attributes ?? {});

    const span: TraceSpan = {
      name: opts.name,
      startTimeMs,
      durationMs,
      status,
      attributes: safeAttrs,
      error,
      parentName: opts.parentName,
    };

    storeSpan(span);
    exportSpan(span);
  }
}

/**
 * Execute a Horizon fetch operation within an OTel-compatible span
 * (issue #757). Emits consistent span attributes for latency and retry
 * counts so operators can correlate Wave CI flakes without scraping logs.
 *
 * Attributes recorded on the span:
 * - `horizon.url`        — host-only Horizon endpoint (path stripped).
 * - `stellar_address`    — redacted account id (first4…last4), when provided.
 * - `horizon.retry_count`— number of retries performed (default 0).
 * - `horizon.latency_ms` — wall-clock latency of the fetch in milliseconds.
 *
 * When tracing is disabled, `fn` is called directly with zero overhead and
 * existing auth/pause/happy-path semantics are preserved.
 *
 * @param opts  Horizon span options (url, account, retryCount, parentName).
 * @param fn    The async Horizon fetch operation to trace.
 * @returns     The resolved value from `fn`.
 */
export async function withHorizonSpan<T>(
  opts: HorizonSpanOptions,
  fn: () => Promise<T>,
): Promise<T> {
  if (!isTracingEnabled()) {
    return fn();
  }

  const startTimeMs = Date.now();
  const retryCount = opts.retryCount ?? 0;
  let status: TraceSpanStatus = 'OK';
  let error: string | undefined;
  let errorAttributes: Record<string, string | number | boolean> = {};

  try {
    const result = await fn();
    return result;
  } catch (err) {
    status = 'ERROR';
    // Issue #913: status/type attributes only — never the response body.
    error = safeSpanErrorMessage(err);
    errorAttributes = horizonErrorSpanAttributes(err);
    throw err;
  } finally {
    const durationMs = Date.now() - startTimeMs;

    const attributes: Record<string, string | number | boolean> = {
      'horizon.url': opts.horizonUrl,
      'horizon.retry_count': retryCount,
      'horizon.latency_ms': durationMs,
      ...errorAttributes,
    };
    if (opts.accountId) {
      attributes['stellar_address'] = opts.accountId;
    }

    const span: TraceSpan = {
      name: 'horizon.fetch_account',
      startTimeMs,
      durationMs,
      status,
      attributes: redactSpanAttributes(attributes),
      error,
      parentName: opts.parentName,
    };

    storeSpan(span);
    exportSpan(span);
  }
}

/**
 * Record a synchronous operation within a named trace span.
 *
 * @param opts  Span options.
 * @param fn    Synchronous operation to trace.
 * @returns     The value returned by `fn`.
 */
export function withSpanSync<T>(
  opts: TraceOptions,
  fn: () => T,
): T {
  if (!isTracingEnabled()) {
    return fn();
  }

  const startTimeMs = Date.now();
  let status: TraceSpanStatus = 'OK';
  let error: string | undefined;

  try {
    const result = fn();
    return result;
  } catch (err) {
    status = 'ERROR';
    error = safeSpanErrorMessage(err);
    throw err;
  } finally {
    const durationMs = Date.now() - startTimeMs;
    const safeAttrs = redactSpanAttributes(opts.attributes ?? {});

    const span: TraceSpan = {
      name: opts.name,
      startTimeMs,
      durationMs,
      status,
      attributes: safeAttrs,
      error,
      parentName: opts.parentName,
    };

    storeSpan(span);
    exportSpan(span);
  }
}

// ---------------------------------------------------------------------------
// Span export
// ---------------------------------------------------------------------------

/**
 * Export a completed span to the configured exporter.
 * Never throws — observability must not break the action.
 */
export function exportSpan(span: TraceSpan): void {
  try {
    const exporter = getExporterType();
    switch (exporter) {
      case 'log':
        core.debug(`[TrustBridge][trace] ${JSON.stringify(span)}`);
        break;
      case 'console':
        console.log(`[TrustBridge][trace] ${JSON.stringify(span)}`);
        break;
      case 'none':
        // Collect but do not emit (used in tests to inspect spans without log noise).
        break;
      case 'otlp':
        // OTLP export is fire-and-forget — errors are swallowed so they never
        // affect the action result. The collector must be running at
        // OTEL_EXPORTER_OTLP_ENDPOINT for this to have any effect.
        void exportOtlp(span).catch(() => {
          // Silently ignore export failures.
        });
        break;
    }
  } catch {
    // Swallow all export errors.
  }
}

/**
 * Fire-and-forget OTLP/HTTP JSON export for a single span.
 * Only called when OTEL_TRACES_EXPORTER=otlp and OTEL_EXPORTER_OTLP_ENDPOINT is set.
 */
async function exportOtlp(span: TraceSpan): Promise<void> {
  const endpoint = process.env['OTEL_EXPORTER_OTLP_ENDPOINT'];
  if (!endpoint) return;

  // Minimal OTLP/JSON payload for a single span
  const otlpPayload = {
    resourceSpans: [
      {
        resource: { attributes: [{ key: 'service.name', value: { stringValue: 'trustbridge-action' } }] },
        scopeSpans: [
          {
            scope: { name: 'trustbridge-action', version: '1' },
            spans: [
              {
                name: span.name,
                kind: 1, // SPAN_KIND_INTERNAL
                startTimeUnixNano: String(span.startTimeMs * 1_000_000),
                endTimeUnixNano: String((span.startTimeMs + span.durationMs) * 1_000_000),
                status: {
                  code: span.status === 'OK' ? 1 : span.status === 'ERROR' ? 2 : 0,
                  message: span.error ?? '',
                },
                attributes: Object.entries(span.attributes).map(([k, v]) => ({
                  key: k,
                  value: typeof v === 'boolean'
                    ? { boolValue: v }
                    : typeof v === 'number'
                      ? { intValue: String(v) }
                      : { stringValue: String(v) },
                })),
              },
            ],
          },
        ],
      },
    ],
  };

  const url = endpoint.replace(/\/$/, '') + '/v1/traces';
  await resolveOutboundFetch()(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(otlpPayload),
    signal: AbortSignal.timeout(3000),
  });
}

// ---------------------------------------------------------------------------
// Named span helpers for the three instrumented phases
// ---------------------------------------------------------------------------

/**
 * Trace the Horizon account fetch phase.
 * Attributes: endpoint kind (primary/fallback), redacted URL, redacted address.
 */
export async function traceHorizonFetch<T>(
  horizonUrl: string,
  stellarAddress: string,
  fn: () => Promise<T>,
): Promise<T> {
  return withSpan(
    {
      name: 'horizon.fetch_account',
      attributes: {
        'horizon_url': horizonUrl,
        'stellar_address': stellarAddress,
      },
    },
    fn,
  );
}

/**
 * Trace the GitHub issue comment post/update phase.
 * Attributes: comment action (create/update), issue number.
 */
export async function traceCommentPost<T>(
  issueNumber: number | null,
  action: 'create' | 'update' | 'skip',
  fn: () => Promise<T>,
): Promise<T> {
  return withSpan(
    {
      name: 'github.post_comment',
      attributes: {
        'issue_number': issueNumber ?? 0,
        'comment_action': action,
      },
    },
    fn,
  );
}

/**
 * Trace the dashboard webhook delivery phase.
 * Attributes: redacted webhook URL, auth mode.
 */
export async function traceWebhookDeliver<T>(
  webhookUrl: string,
  authMode: string,
  fn: () => Promise<T>,
): Promise<T> {
  return withSpan(
    {
      name: 'webhook.deliver',
      attributes: {
        'webhook_url': webhookUrl,
        'auth_mode': authMode,
      },
    },
    fn,
  );
}

/**
 * Trace the full action run (root span).
 * Attributes: redacted address, reason code, valid flag.
 */
export async function traceActionRun<T>(
  stellarAddress: string,
  fn: () => Promise<T>,
): Promise<T> {
  return withSpan(
    {
      name: 'trustbridge.run',
      attributes: {
        'stellar_address': stellarAddress,
      },
    },
    fn,
  );
}

// ---------------------------------------------------------------------------
// Summary export
// ---------------------------------------------------------------------------

/**
 * Emit a human-readable summary of all collected spans to `core.info`.
 * Called at the end of a run when tracing is enabled.
 * Never throws.
 */
export function emitTraceSummary(): void {
  if (!isTracingEnabled()) return;
  try {
    const spans = getTraceSpans();
    if (spans.length === 0) return;
    const totalMs = spans.reduce((sum, s) => sum + s.durationMs, 0);
    const errorCount = spans.filter((s) => s.status === 'ERROR').length;
    core.info(
      `[TrustBridge][trace] Run complete — ${spans.length} span(s), ` +
      `${totalMs}ms total, ${errorCount} error(s). ` +
      `Set OTEL_TRACES_EXPORTER=otlp + OTEL_EXPORTER_OTLP_ENDPOINT to forward to a collector.`,
    );
  } catch {
    // Never throw from observability.
  }
}
