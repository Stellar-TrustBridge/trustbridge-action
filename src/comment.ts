import { effectiveReasonCode } from './reasonCodes';
import * as core from "@actions/core";
import * as fs from "fs";
import * as path from "path";
import * as github from "@actions/github";
import {
  CheckConfig,
  STELLAR_BASE_RESERVE_XLM,
  STELLAR_MIN_ACCOUNT_BALANCE_XLM,
  buildValidationGate,
  ValidationResult,
  estimateTrustlineSetupCost,
} from "./checks";
import {
  buildAccountViewerLink,
  buildChangeTrustLink,
  buildLobstrLink,
  buildSep0007PayLink,
  buildSep0010ChallengeSnippet,
  inferStellarNetwork,
  buildFaqLinkForCheck,
  type LinkHostPolicy,
} from './links';
import {
  buildOnboardingChecklist,
  buildAssetTrustlineTable,
  escapeMarkdownInline,
  extractChecklistState,
  inlineCode,
  markdownLinesOutsideCode,
  wrapMarkdownTableCell,
  type AssetTrustlineRow,
} from './markdown';
import { buildTemplateContext, loadCommentTemplate } from './template';
import { getOctokitProxyOptions } from './proxy';
import { MetricsCollector } from './metrics';
import {
  formatSnoozeMarker,
  parseSnoozeMarker,
  evaluateCombinedSnoozeState,
  CommentReaction,
  SNOOZE_REASON_CODE,
  SNOOZE_AUDIT_CHECK,
  formatSnoozeExpiry,
  type SnoozeState,
} from './snooze';
import {
  buildDiagnosticsBlock,
  DiagnosticsConfig,
  formatCorrelationFooter,
  formatCorrelationMarker,
} from './diagnostics';
import { Locale, getStrings } from './i18n';
import { formatDeltaMarkdown, ValidationDelta } from './delta';
import { traceCommentPost } from './tracing';
import { redactStellarAddress, logInfo } from './logger';
import type { LogContext } from './logger';

/**
 * Semantic schema version embedded in every TrustBridge issue comment.
 * Bump when the comment body structure (sections, markers, remediation
 * shape, etc.) changes in a way that downstream consumers or future
 * versions of this action need to detect.
 */
export const COMMENT_SCHEMA_VERSION = "1.1.0";

export interface CommentConfig extends CheckConfig {
  stellarAddress: string;
  horizonUrl: string;
  failOnMissing?: boolean;
  waitUntilFunded?: boolean;
  waitUntilFundedTimeoutMs?: number;
  waitUntilFundedIntervalMs?: number;
  stickyComment?: boolean;
  /**
   * When true (default), append an onboarding checklist task list whose
   * checkboxes reflect live ValidationResult state (fund → trustline →
   * verify balance). Set false to omit the block.
   */
  onboardingChecklist?: boolean;
  /** Emit SEP-0007 wallet deep links (web+stellar:pay) in the comment. */
  sep0007DeepLinks?: boolean;
  /** Optional origin domain for SEP-0007 URIs (§3.4). */
  sep0007OriginDomain?: string;
  /**
   * When true, the comment reveals the full `horizon_url` host (still
   * address-redacted). When false/omitted, only the URL scheme is shown —
   * a private Horizon mirror's hostname can itself be sensitive
   * infrastructure information and should not be posted to a (potentially
   * public) issue by default.
   */
  debugMode?: boolean;
  /**
   * When provided, a hardened metrics JSON block is appended to the comment
   * as a fenced code block. Callers should pass a fresh `MetricsCollector`
   * snapshot so the comment reflects the run that generated it.
   */
  metricsSnapshot?: MetricsCollector;
  /**
   * Locale for comment strings (e.g., 'en', 'es', 'pt').
   * Falls back to English if unset or invalid.
   */
  locale?: Locale;
  /**
   * When provided and `debugMode` is true, appends an expert diagnostics
   * collapsible block with Horizon request details and normalized inputs.
   * Never includes secrets. (Issue #102)
   */
  diagnosticsConfig?: DiagnosticsConfig;
  /**
   * Optional base URL for FAQ/docs deep links. When set, failing check
   * bullets link to anchor-level FAQ entries in docs/FAQ.md.
   * Defaults to the repo's docs/FAQ.md. Invalid values fall back to the
   * default silently so comment posting is never blocked. (Issue #104)
   */
  docsBaseUrl?: string;
  /**
   * Host policy applied to `docsBaseUrl` and `sep0010DashboardUrl`: look-alike
   * (non-ASCII / punycode) hosts are rejected unless allowlisted here (Issue #963).
   */
  linkHostPolicy?: LinkHostPolicy;
  /**
   * Delta vs previous validation run (Issue #148). When present, a delta
   * section is appended to the comment showing newly-passed/failed checks.
   */
  delta?: ValidationDelta | null;
  /**
   * SEP-0010 challenge proof (Issue #252). Optional — when either field is set,
   * a "Proof of wallet control" snippet is appended to the comment. Does not
   * block `ready` unless the caller explicitly gates on it. Prefer
   * `sep0010DashboardUrl` over raw `sep0010ChallengeXdr` to avoid leaking
   * nonces in public issues.
   */
  sep0010ChallengeXdr?: string;
  /**
   * Pre-rendered Markdown sections (address conflict report, delta vs the
   * previous run) appended just before the custom template and footer
   * (Issues #1087, #1088). Empty strings are skipped.
   */
  extraSections?: string[];
  sep0010DashboardUrl?: string;
  /**
   * Optional workspace-relative (or absolute) path to a Markdown partial
   * file that is appended to the comment just before the footer (#312).
   *
   * The partial supports `{{variable}}` interpolation for safe substitution
   * of account, asset, issuer, network, horizon, status, and i18n strings
   * (`{{locale:KEY}}`). All substituted values are escaped through
   * `escapeMarkdownInline` to prevent Markdown injection. Dangerous patterns
   * (prototype-chain keys, <script>, javascript:, inline event handlers) are
   * rejected before interpolation. The file must reside inside the workspace
   * root (path traversal is blocked) and must not exceed 8 KB.
   *
   * Leave unset or empty to disable the feature entirely.
   */
  customCommentTemplatePath?: string;
  /**
   * Per-asset trustline status for the `assets_json` input (Issue #552).
   * When non-empty, a per-asset breakdown table is rendered after the
   * Balances section so the comment matches the behaviour documented in
   * `action.yml` for `assets_trustline_status` / `trustlines_summary`.
   * Leave undefined/empty to omit the section (single-asset runs).
   */
  assets?: AssetTrustlineRow[];
  existingCommentBody?: string;
  /**
   * When true, redact Stellar addresses (G‑ and C‑addresses) in the comment
   * body using the same redaction format as log output (`redactStellarAddress`
   * from `logger.ts`). SEP-0007 wallet deep links are omitted because they
   * require the full destination address.
   *
   * Matches the `privacy_mode` action input.
   */
  privacyMode?: boolean;
  /**
   * Per-run correlation id from `initCorrelationId` in `src/diagnostics.ts`
   * (Issue #904). Only rendered when `correlationFooter` is true.
   */
  correlationId?: string;
  /**
   * When true and `correlationId` is valid, append a hidden
   * `<!-- trustbridge-action:correlation-id:… -->` marker and a visible
   * "Correlation ID" line under the footer so support can match the comment
   * to the Actions log. The action enables it when `debug_mode: true`.
   * Default false — the comment is byte-identical to earlier releases.
   */
  correlationFooter?: boolean;
}

/**
 * Structured log context for a snooze-suppressed comment update (Issue #908).
 * Mirrors `buildSnoozeAuditLogContext` in `src/snooze.ts` (same stable
 * `reason_code` / `check` keys) with `event: snooze_comment_suppressed`.
 */
export function buildSnoozeSuppressionLogContext(
  state: SnoozeState,
  snoozeWindowMs: number,
  issueNumber?: number,
): LogContext {
  const remainingMs =
    state.elapsedMs !== undefined ? Math.max(0, snoozeWindowMs - state.elapsedMs) : undefined;
  const expiresAt =
    state.lastTimestamp !== undefined ? state.lastTimestamp + snoozeWindowMs : undefined;
  const context: LogContext = {
    component: 'snooze',
    event: 'snooze_comment_suppressed',
    reason_code: SNOOZE_REASON_CODE,
    check: SNOOZE_AUDIT_CHECK,
    source: state.lastStatus !== undefined ? 'marker' : 'reaction',
    snoozeWindowMs,
    elapsedMs: state.elapsedMs ?? null,
    remainingMs: remainingMs ?? null,
    expiresAt: formatSnoozeExpiry(expiresAt),
  };
  if (issueNumber !== undefined) context['issueNumber'] = issueNumber;
  return context;
}

export const TRUSTBRIDGE_FOOTER =
  "_Posted by [trustbridge-action](https://github.com/Stellar-TrustBridge/trustbridge-action)_";

/**
 * Legacy hidden marker (pre-schema-version). Kept for backward
 * compatibility in `findStickyComment` so comments posted by older
 * releases of the action are still eligible for upsert.
 */
export const STICKY_COMMENT_MARKER_LEGACY =
  "<!-- trustbridge-action:sticky-comment -->";

/**
 * Hidden marker embedded in every TrustBridge comment body. Includes the
 * comment schema version so future releases can detect the format of a
 * prior comment and decide whether to update it in place or post a new
 * one.
 */
export const STICKY_COMMENT_MARKER = `<!-- trustbridge-action:sticky-comment:schema-v${COMMENT_SCHEMA_VERSION} -->`;

function statusIcon(passed: boolean): string {
  return passed ? "✅" : "❌";
}

export const MAX_COMMENT_LENGTH = 64000;
const TRUNCATION_NOTICE =
  "\n\n_... [Truncated due to GitHub length limits. See workflow logs for full details.]_";
export const COMMENT_TRUNCATED_MARKER =
  "<!-- trustbridge-action:comment-truncated -->";

export function formatCommentBody(
  result: ValidationResult,
  config: CommentConfig,
): string {
  const stellarLabNetwork = inferStellarNetwork(config.horizonUrl);
  const gate = buildValidationGate(result);
  const strings = getStrings(config.locale ?? "en");
  const assetBalanceCheckEnabled = !!config.minAssetBalance;

  // Issue #691 — redact Soroban C‑addresses when privacy mode is on,
  // using the same `redactStellarAddress` helper as log output.
  const displayAddress = config.privacyMode
    ? redactStellarAddress(config.stellarAddress)
    : config.stellarAddress;
  const displayIssuer = config.privacyMode
    ? redactStellarAddress(config.assetIssuer)
    : config.assetIssuer;

  // Generate snooze marker with current check status (Issue #155)
  const snoozeMarker = formatSnoozeMarker(result.valid ? "pass" : "fail");

  const buildWithRemediation = (remediation: string | undefined): string => {
    // Per-asset trustline table for `assets_json` (Issue #552). Rendered
    // right after the Balances section so the per-asset state sits next to
    // the primary asset balance line. When no additional assets are
    // configured (or all entries were deduplicated) the table is empty and
    // the comment stays byte-identical to single-asset runs.
    const assetTable = buildAssetTrustlineTable(config.assets ?? []);

    const lines: string[] = [
      STICKY_COMMENT_MARKER,
      `<!-- trustbridge-action:schema-version:${COMMENT_SCHEMA_VERSION} -->`,
      snoozeMarker,
      "## TrustBridge — Stellar Account Check",
      "",
      `${strings.checkedAccount} ${inlineCode(displayAddress)}`,
      `${strings.horizon} ${inlineCode(config.horizonUrl)}`,
      `${strings.asset} **${config.assetCode}** · Issuer: ${inlineCode(displayIssuer)}`,
    ];

    lines.push(
      "",
      `### ${strings.resultsHeading}`,
      "",
      '| Status | Check | Reason |',
      '| --- | --- | --- |',
    );

    for (const check of result.checks) {
      // Append a FAQ deep link for failing checks so contributors land on the
      // exact fix (Issue #104). Passing checks do not include the link to keep
      // the happy path clean.
      let faqSuffix = "";
      if (!check.passed) {
        const faqUrl = buildFaqLinkForCheck(check.label, config.docsBaseUrl, config.linkHostPolicy);
        if (faqUrl) {
          faqSuffix = ` [→ FAQ](${faqUrl})`;
        }
      }
      lines.push(
        `| ${statusIcon(check.passed)} | **${wrapMarkdownTableCell(check.label)}** | ${wrapMarkdownTableCell(check.detail)}${faqSuffix} |`,
      );
    }

    // Issuer-authorization banner (Issue #729 — unauthorized_trustline_policy).
    // The trustline check passes in `warn` mode, so without an explicit
    // banner the only signal is a sentence buried inside a ✅ bullet — triage
    // cannot tell an informational warning apart from a blocking policy
    // failure. Warn mode therefore uses a ⚠️ heading and states explicitly
    // that the run is NOT failed; `fail` mode uses a 🚫 heading and surfaces
    // the matching `reason_code`. `ignore` renders nothing, matching the
    // "no additional check or warning" contract of the policy.
    const unauthorizedPolicy = result.unauthorizedTrustlinePolicy ?? 'warn';
    if (result.trustlineAuthorized === false && unauthorizedPolicy !== 'ignore') {
      const blocking = unauthorizedPolicy === 'fail';
      const authFaqUrl = buildFaqLinkForCheck(
        `${config.assetCode} trustline`,
        config.docsBaseUrl,
        config.linkHostPolicy,
      );
      lines.push(
        "",
        `> ${blocking ? '🚫' : '⚠️'} **${escapeMarkdownInline(strings.unauthorizedTrustlineHeading)}**`,
        `> - ${blocking ? strings.unauthorizedTrustlineFail : strings.unauthorizedTrustlineWarn}`,
        `> - ${blocking ? strings.unauthorizedTrustlineFailNote : strings.unauthorizedTrustlineWarnNote}`,
        `> - ${strings.reasonCode} ${inlineCode(blocking ? 'TRUSTLINE_UNAUTHORIZED' : 'SUCCESS')}`,
        authFaqUrl ? `> - [→ FAQ](${authFaqUrl})` : "",
      );
    }

    // Circuit breaker banner (Issue #434) — a run that fast-failed because the
    // Horizon circuit was open must say so, otherwise the Results list looks
    // like a plain account failure and triage chases the wrong root cause.
    // Rendered immediately after Results so it is the first thing a maintainer
    // reads. Contains no account data, addresses, or balances.
    if (result.circuitOpen) {      lines.push(
        "",
        `> ⚡ **${strings.circuitBreakerHeading}**`,
        `> - ${strings.circuitBreakerOpen}`,
        `> - ${strings.circuitBreakerRecoveryHint}`,
        `> - ${strings.circuitBreakerReasonCode}`,
      );
    }

    // Onboarding checklist (Issue #154) — default on unless explicitly disabled.
    if (config.onboardingChecklist !== false) {
      // Preserve any manually-checked boxes from the previous sticky comment
      // (Issue #311).  extractChecklistState parses only the known allowlisted
      // labels (across every supported locale) so a crafted comment body
      // cannot inject arbitrary state and a locale switch does not lose state.
      const previousChecks =
        config.existingCommentBody
          ? extractChecklistState(config.existingCommentBody)
          : undefined;

      lines.push(
        "",
        buildOnboardingChecklist(result, {
          assetCode: config.assetCode,
          minXlmReserve: config.minXlmReserve,
          locale: config.locale,
          previousChecks,
        }),
      );
    }


    // Ledger freshness / lag alert (Issue #107) — surfaced as a distinct banner
    // so contributors clearly understand it is about Horizon data quality, not
    // their wallet state.
    if (result.ledgerFreshnessResult) {
      const fr = result.ledgerFreshnessResult;
      const icon =
        fr.status === "ok" ? "✅" : fr.status === "stale" ? "⚠️" : "ℹ️";
      const lagDisplay =
        fr.lagSeconds !== null ? `${fr.lagSeconds.toFixed(1)}s` : "_unknown_";
      const ledgerDisplay =
        fr.latestLedger !== null ? `#${fr.latestLedger}` : "_unknown_";
      lines.push(
        "",
        `> ${icon} **Ledger freshness** — ${fr.message}`,
        `> - Measured lag: \`${lagDisplay}\` · Latest ledger: \`${ledgerDisplay}\``,
        fr.blocksValid
          ? "> - ❌ This is treated as a **hard failure** (`ledger_freshness_fail_on_stale: true`)."
          : fr.status === "stale"
            ? "> - ⚠️ This is an **informational warning** (`ledger_freshness_fail_on_stale: false`). Results may not reflect the current network state."
            : "",
      );
    }

    if (result.networkPassphraseMismatch) {
      const mismatch = result.networkPassphraseMismatch;
      lines.push(
        '',
        '🚨 **Network passphrase mismatch detected**',
        `- **Expected:** ${inlineCode(mismatch.expectedPassphrase)}`,
        `- **Horizon reports:** ${inlineCode(mismatch.actualPassphrase)}`,
        `- ${mismatch.message}`,
        '- This is a configuration error and can cause account lookups to return 404 errors.',
      );
    }

    const deltaSection = formatDeltaMarkdown(config.delta);
    if (deltaSection) {
      lines.push("", deltaSection);
    }

    // Validation gate (Issue #450) — the machine-readable verdict that the
    // `ready` / `reason_code` action outputs expose. Surfacing it here means a
    // dashboard triager can read the reason code straight from the comment
    // instead of digging through the Actions log.
    // Issue #921: empty/whitespace reason codes fall back via effectiveReasonCode.
    const trimmedReason = result.reasonCode?.trim();
    const reasonCode = effectiveReasonCode({
      valid: result.valid,
      reasonCode: trimmedReason ? (trimmedReason as typeof result.reasonCode) : undefined,
    });
    lines.push(
      "",
      `### ${strings.validationGateHeading}`,
      "",
      gate.ready
        ? `- ${strings.readyToProceed}`
        : `- ${strings.blockedBy} ${gate.failedLabels.join(", ")}`,
      `- ${strings.passedChecks} ${gate.passedChecks}/${gate.totalChecks}`,
      `- ${strings.failedChecks} ${gate.failedChecks}`,
      `- ${strings.readyFlag} \`${String(gate.ready)}\``,
      `- ${strings.reasonCode} ${inlineCode(reasonCode)}`,
      "",
      `### ${strings.balancesHeading}`,
      "",
      `- **Native XLM balance:** ${result.xlmBalance === "unknown" ? "_unknown_" : `\`${result.xlmBalance} XLM\``}`,
      result.reserveRequirement
        ? `- **Minimum required (XLM reserve):** \`${result.reserveRequirement.required} XLM\` (protocol minimum \`${result.reserveRequirement.protocolMinimum} XLM\` from ${result.reserveRequirement.subentryCount} subentries/sponsorship, configured floor \`${result.reserveRequirement.configuredFloor} XLM\`)`
        : `- **Minimum required (XLM reserve):** \`${config.minXlmReserve} XLM\``,
      // Split display: trustline vs native (Issue #246) — deterministic, 7-decimal, handles missing/0 balance
      (() => {
        const asset = config.assetCode;
        const bal = result.assetBalance ?? "0";
        const trustline = result.trustlineExists;
        if (bal === "unknown") {
          return `- **${asset} trustline balance:** _unknown_ (trustline ${trustline ? "exists" : "missing"})`;
        }
        if (!trustline) {
          return `- **${asset} trustline balance:** \`0 ${asset}\` — no trustline configured`;
        }
        // Trustline exists — show 7-decimal balance (Horizon always 7dp) and optional limit
        const limitNote = result.trustlineLimit
          ? ` (limit \`${result.trustlineLimit} ${asset}\`)`
          : "";
        return `- **${asset} trustline balance:** \`${bal} ${asset}\`${limitNote}`;
      })(),
      // Spread keeps the happy path byte-identical: when there is no table
      // we emit exactly the one blank line that preceded this section.
      ...(assetTable ? ["", assetTable, ""] : [""]),
      `### ${strings.setupCostHeading}`,
      "",
      `- ${strings.minimumAccountBalance} **${STELLAR_MIN_ACCOUNT_BALANCE_XLM} XLM**`,
      `- ${strings.baseReservePerTrustline} **${STELLAR_BASE_RESERVE_XLM} XLM**`,
      `- ${strings.typicalMinimumToFund} **~${estimateTrustlineSetupCost()} XLM**`,
      "",
      `### ${strings.addTrustlineHeading}`,
      "",
      `- [${strings.viewAccountOnLab}](${buildAccountViewerLink(displayAddress, stellarLabNetwork)})`,
      `- [${strings.openTransactionBuilder}](${buildChangeTrustLink(stellarLabNetwork)})`,
      `- [${strings.lobstrWallet}](${buildLobstrLink()}) — ${strings.lobstrDescription} **${config.assetCode}** from issuer \`${displayIssuer}\``,
    );

    // SEP-0007 wallet deep links (Issue #44) — independent of the checklist flag.
    // Skipped in privacy mode because the destination address would be redacted
    // and the resulting URI would be non-functional (Issue #691).
    if (config.sep0007DeepLinks && !config.privacyMode) {
      const payLink = buildSep0007PayLink({
        destination: config.stellarAddress,
        amount: String(STELLAR_MIN_ACCOUNT_BALANCE_XLM),
        msg: `Activate Stellar account for ${config.assetCode} trustline`,
        network: stellarLabNetwork,
        originDomain: config.sep0007OriginDomain || undefined,
      });
      lines.push(
        "",
        `### ${strings.sepWalletActionsHeading}`,
        "",
        `_${strings.sepWalletActionsDescription}_`,
        "",
        `- [${strings.sendXlmToActivate.replace("{amount}", String(STELLAR_MIN_ACCOUNT_BALANCE_XLM))}](${payLink})`,
      );
    }

    // SEP-0010 challenge snippet (Issue #252) — optional, does not block ready.
    // Prefer the dashboard proof link over a raw XDR to avoid leaking nonces in
    // public issues.
    const sep0010Snippet = buildSep0010ChallengeSnippet({
      challengeXdr: config.sep0010ChallengeXdr,
      dashboardUrl: config.sep0010DashboardUrl,
      linkHostPolicy: config.linkHostPolicy,
      network: stellarLabNetwork,
      stellarAddress: displayAddress,
    });
    if (sep0010Snippet) {
      lines.push(
        "",
        "### Proof of wallet control (SEP-0010)",
        "",
        sep0010Snippet,
        "",
        "_This section is informational and does not affect `ready` unless your workflow explicitly gates on it. Prefer a dashboard Freighter proof link over a raw challenge XDR to avoid reusing nonces._",
      );
    }

    // Sponsorship info explainer (Issue #141)
    if (
      result.sponsorshipInfo &&
      (result.sponsorshipInfo.numSponsoring > 0 ||
        result.sponsorshipInfo.numSponsored > 0)
    ) {
      const { numSponsoring, numSponsored } = result.sponsorshipInfo;
      const netSponsorship = numSponsoring - numSponsored;

      lines.push(
        "",
        "### Sponsorship status",
        "",
        numSponsored > 0
          ? `**This account is sponsored.** Another account is covering some or all of its reserve requirements.`
          : "**This account sponsors other accounts** and may have reduced available balance.",
        "",
        `- Accounts this account sponsors: **${numSponsoring}**`,
        `- Accounts sponsoring this account: **${numSponsored}**`,
        `- Net sponsorship effect: **${netSponsorship > 0 ? "+" : ""}${netSponsorship}** ${
          netSponsorship > 0
            ? "reserve entries (increases requirement)"
            : netSponsorship < 0
              ? "reserve entries (reduces requirement)"
              : "entries (balanced)"
        }`,
        "",
      );

      if (result.reserveRequirement) {
        const baseReserve = 2 * 0.5;
        const subentryReserve = result.reserveRequirement.subentryCount * 0.5;
        const sponsorshipAdjustment = netSponsorship * 0.5;

        lines.push(
          "**Reserve calculation breakdown:**",
          "",
          "```",
          `Base reserves (2):           ${baseReserve.toFixed(1)} XLM`,
          `Subentries (${result.reserveRequirement.subentryCount}):            ${subentryReserve > 0 ? "+" : " "}${subentryReserve.toFixed(1)} XLM`,
          numSponsoring > 0 || numSponsored > 0
            ? `Sponsorship (${numSponsoring} - ${numSponsored}):    ${sponsorshipAdjustment >= 0 ? "+" : ""}${sponsorshipAdjustment.toFixed(1)} XLM`
            : "",
          "---------------------------------",
          `Protocol minimum:            ${result.reserveRequirement.protocolMinimum.toFixed(1)} XLM`,
          result.reserveRequirement.configuredFloor > result.reserveRequirement.protocolMinimum
            ? `Configured floor:            ${result.reserveRequirement.configuredFloor.toFixed(1)} XLM`
            : "",
          `Required (final):            ${result.reserveRequirement.required.toFixed(1)} XLM`,
          "```",
          "",
        );
      }

      lines.push(
        "**Reserve implications:** Sponsored accounts may have different reserve requirements than their balance suggests. The sponsoring account bears the reserve cost.",
        "",
        numSponsored > 0 && numSponsoring === 0
          ? `> \u2139\ufe0f **For contributors:** Since this account is fully sponsored, you may need less XLM than the displayed requirement. However, the sponsor must maintain sufficient reserves.`
          : numSponsoring > 0
            ? `> \u26a0\ufe0f **Sponsoring ${numSponsoring} account${numSponsoring > 1 ? "s" : ""} adds ${(numSponsoring * 0.5).toFixed(1)} XLM to your reserve requirement.** Deep sponsorship chains (sponsor-of-sponsor patterns) can cause unexpected reserve exhaustion if intermediate sponsors become underfunded.`
            : "",
        "",
        "[Learn more about sponsorship](https://developers.stellar.org/learn/fundamentals/stellar-data-structures/ledger-entries#sponsorships) | [CAP-0033 spec](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0033.md)",
      );
    }

    if (remediation) {
      lines.push("", `### ${strings.remediationHeading}`, "", remediation);
    }

    lines.push(
      "",
      `### ${strings.configurationSummaryHeading}`,
      "",
      `| ${strings.inputColumn} | ${strings.valueColumn} |`,
      `| --- | --- |`,
      `| \`fail_on_missing\` | ${config.failOnMissing === undefined ? "_default (true)_" : config.failOnMissing ? strings.failOnMissingTrue : strings.failOnMissingFalse} |`,
      `| \`sticky_comment\` | ${config.stickyComment === undefined ? "_default (true)_" : config.stickyComment ? strings.stickyCommentTrue : strings.stickyCommentFalse} |`,
      `| \`wait_until_funded\` | ${config.waitUntilFunded ? strings.waitUntilFundedTrue : strings.waitUntilFundedFalse} |`,
      `| \`onboarding_checklist\` | \`${config.onboardingChecklist === false ? "false" : "true"}\` |`,
    );

    // Ledger freshness config row
    if (config.checkLedgerFreshness) {
      lines.push(
        `| \`check_ledger_freshness\` | \`true\` |`,
        `| \`max_ledger_lag_seconds\` | \`${config.maxLedgerLagSeconds ?? 60}s\` |`,
        `| \`ledger_freshness_fail_on_stale\` | \`${config.ledgerFreshnessFailOnStale ? "true (hard fail)" : "false (warn only)"}\` |`,
      );
    }

    if (assetBalanceCheckEnabled) {
      lines.push(
        `| \`min_asset_balance\` | \`${config.minAssetBalance} ${config.assetCode}\` |`,
      );
    }

    if (config.waitUntilFunded) {
      const timeout = config.waitUntilFundedTimeoutMs ?? 120000;
      const interval = config.waitUntilFundedIntervalMs ?? 5000;
      lines.push(
        `| \`wait_until_funded_timeout_ms\` | ${strings.waitUntilFundedTimeoutMs.replace("{ms}", String(timeout))} |`,
        `| \`wait_until_funded_interval_ms\` | ${strings.waitUntilFundedIntervalMs.replace("{ms}", String(interval))} |`,
      );
    }

    lines.push(
      "",
      `### ${strings.outputsHeading}`,
      "",
      `_${strings.outputsDescription}_`,
      "",
      `| ${strings.outputColumn} | ${strings.valueRunColumn} | ${strings.descriptionColumn} |`,
      `| --- | --- | --- |`,
      `| \`account_funded\` | \`${String(result.accountFunded)}\` | ${strings.accountFundedOutput} |`,
      `| \`trustline_exists\` | \`${String(result.trustlineExists)}\` | ${strings.trustlineExistsOutput.replace("{assetCode}", config.assetCode)} |`,
      `| \`xlm_balance\` | \`${result.xlmBalance}\` | ${strings.xlmBalanceOutput} |`,
      `| \`native_balance\` | \`${result.xlmBalance}\` | Native XLM balance (alias of \`xlm_balance\`, 7-decimal string) |`,
      `| \`asset_balance\` | \`${result.assetBalance ?? "0"}\` | ${config.assetCode} trustline balance (7-decimal string, \`0\` if no trustline, \`unknown\` on Horizon error) |`,
      `| \`comment_url\` | _set after posting_ | ${strings.commentUrlOutput} |`,
    );

    // Hardened metrics JSON export (Issue #33)
    if (config.metricsSnapshot) {
      const metricsJson = buildHardenedMetricsJson(config.metricsSnapshot);
      lines.push(
        "",
        `### ${strings.metricsHeading}`,
        "",
        `_${strings.metricsDescription}_`,
        "",
        "```json",
        metricsJson,
        "```",
      );
    }

    // Expert diagnostics block (Issue #102) — only appended in debug/expert mode
    if (config.debugMode && config.diagnosticsConfig) {
      const diagnosticsBlock = buildDiagnosticsBlock(config.diagnosticsConfig);
      if (diagnosticsBlock) {
        lines.push(diagnosticsBlock);
      }
    }

    for (const section of config.extraSections ?? []) {
      if (section && section.trim()) lines.push('', section.trimEnd());
    }

    // Custom comment template partial (#312) — injected just before the footer.
    // Path validation, size check, content security, and interpolation escaping
    // are all handled in loadCommentTemplate / validateTemplateContent.
    if (config.customCommentTemplatePath) {
      try {
        const templateCtx = buildTemplateContext({
          stellarAddress: displayAddress,
          assetCode: config.assetCode,
          assetIssuer: displayIssuer,
          horizonUrl: config.horizonUrl,
          network: inferStellarNetwork(config.horizonUrl),
          valid: result.valid,
          locale: config.locale ?? 'en',
        });
        const partial = loadCommentTemplate(config.customCommentTemplatePath, templateCtx);
        if (partial !== undefined) {
          lines.push('', partial);
        } else {
          // File not found — warn without blocking the comment.
          core.warning(
            `custom_comment_template_path "${config.customCommentTemplatePath}" was not found in the workspace. ` +
              'The template partial will be omitted from this comment.',
          );
        }
      } catch (templateErr) {
        const message = templateErr instanceof Error ? templateErr.message : String(templateErr);
        core.warning(
          `Failed to load custom comment template ("${config.customCommentTemplatePath}"): ${message}. ` +
            'The template partial will be omitted from this comment.',
        );
      }
    }

    lines.push("", "---", TRUSTBRIDGE_FOOTER);

    // Correlation id footer (Issue #904) — opt-in, rendered after the
    // standard footer so the contributor-facing content is unchanged.
    if (config.correlationFooter) {
      const correlationFooter = formatCorrelationFooter(config.correlationId);
      if (correlationFooter) {
        lines.push(formatCorrelationMarker(config.correlationId), correlationFooter);
      }
    }

    return lines.join("\n");
  };

  let fullBody = buildWithRemediation(result.remediation);

  if (Buffer.byteLength(fullBody, "utf8") > MAX_COMMENT_LENGTH) {
    const suffix = `\n\n${COMMENT_TRUNCATED_MARKER}${TRUNCATION_NOTICE}`;
    const bodyBudget =
      MAX_COMMENT_LENGTH - Buffer.byteLength(suffix, "utf8");
    const bodyWithoutRemediation = buildWithRemediation(undefined);

    let prioritizedBody = bodyWithoutRemediation;
    if (result.remediation) {
      const bodyWithPlaceholder = buildWithRemediation("x");
      const fixedRemediationBytes =
        Buffer.byteLength(bodyWithPlaceholder, "utf8") -
        Buffer.byteLength(bodyWithoutRemediation, "utf8") -
        1;
      const remediationBudget =
        bodyBudget -
        Buffer.byteLength(bodyWithoutRemediation, "utf8") -
        fixedRemediationBytes;
      const remediationPrefix = takeUtf8Prefix(
        result.remediation,
        Math.max(0, remediationBudget),
      );
      prioritizedBody = buildWithRemediation(
        remediationPrefix || undefined,
      );
    }

    fullBody = takeUtf8PrefixAtLineBoundary(
      prioritizedBody,
      Math.max(0, bodyBudget),
    );
    fullBody += suffix;
    core.info(
      "Comment body exceeded the safe length limit; oversized remediation was shortened to preserve core checklist sections.",
    );
  }

  return fullBody;
}

/**
 * Build a hardened metrics JSON string safe for embedding in a GitHub issue
 * comment.
 *
 * "Hardened" means:
 *   1. Only structural/aggregate fields are included (no raw balances, no
 *      account addresses, no Horizon URLs).
 *   2. The JSON is produced via `JSON.stringify` with a replacer so
 *      unintended fields cannot sneak in via future `MetricsCollector`
 *      additions.
 *   3. The output is size-capped at `MAX_METRICS_JSON_BYTES`; if exceeded,
 *      a truncation notice replaces the body so the comment never exceeds
 *      GitHub's comment size limit.
 *
 * @internal Exported for testing.
 */
export const MAX_METRICS_JSON_BYTES = 4096;

export function buildHardenedMetricsJson(metrics: MetricsCollector): string {
  const summary = metrics.getSummary();

  // Strip metric tags entirely — tags may contain contract addresses.
  const safeSummary = {
    totalMetrics: summary.totalMetrics,
    counters: summary.counters,
    metrics: summary.metrics.map((m) => ({
      name: m.name,
      value: m.value,
      unit: m.unit,
      timestamp: m.timestamp,
      // tags deliberately omitted
    })),
  };

  let json: string;
  try {
    json = JSON.stringify(safeSummary, null, 2);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return JSON.stringify({
      error: `metrics serialisation failed: ${message}`,
    });
  }

  if (Buffer.byteLength(json, "utf8") > MAX_METRICS_JSON_BYTES) {
    const truncated = {
      totalMetrics: safeSummary.totalMetrics,
      counters: safeSummary.counters,
      truncated: true,
      note: `Metrics body exceeded ${MAX_METRICS_JSON_BYTES} bytes and was omitted.`,
    };
    return JSON.stringify(truncated, null, 2);
  }

  return json;
}

/**
 * GitHub's documented maximum body size for issue comments is 65,536
 * characters. We keep a small safety margin so the truncation notice and
 * surrounding HTML markers always fit within the limit.
 */
export const COMMENT_SIZE_LIMIT_BYTES = 65536;

/**
 * Number of bytes reserved for the truncation notice appended to the
 * shortened comment. Sized to comfortably hold the notice text plus the
 * footer.
 */
export const COMMENT_TRUNCATION_NOTICE_BYTES = 512;

function takeUtf8Prefix(text: string, byteLimit: number): string {
  let prefix = "";
  let bytesUsed = 0;
  for (const character of text) {
    const characterBytes = Buffer.byteLength(character, "utf8");
    if (bytesUsed + characterBytes > byteLimit) break;
    prefix += character;
    bytesUsed += characterBytes;
  }
  return prefix;
}

function takeUtf8PrefixAtLineBoundary(
  text: string,
  byteLimit: number,
): string {
  const prefix = takeUtf8Prefix(text, byteLimit);
  if (prefix.length === text.length) return prefix;

  const lastLineBreak = prefix.lastIndexOf("\n");
  return lastLineBreak >= 0 ? prefix.slice(0, lastLineBreak + 1) : prefix;
}

/**
 * Build a truncated comment body that fits within the given size limit.
 *
 * The body is shortened on a Unicode code-point boundary, then the footer,
 * truncation metadata, and stable notice are appended. A line boundary is
 * preferred when one fits within the budget.
 *
 * @param fullBody  The full comment body produced by `formatCommentBody`.
 * @param reportPath  Workspace-relative path where the full report was written.
 * @param sizeLimit  Maximum comment body size in bytes (defaults to `COMMENT_SIZE_LIMIT_BYTES`).
 *                   Pass a smaller value for GHES instances with custom limits.
 * @returns A comment body that fits within the given size limit.
 *
 * @internal Exported for testing.
 */
export function buildTruncatedCommentBody(
  fullBody: string,
  reportPath: string,
  sizeLimit: number = COMMENT_SIZE_LIMIT_BYTES,
): string {
  const notice = [
    "",
    "---",
    "> **⚠️ Report truncated** — this comment exceeded GitHub's size limit.",
    `> The full validation report has been written to \`${reportPath}\` in the workflow workspace.`,
    "> Upload it as a workflow artifact using `actions/upload-artifact` to make it available for download.",
    "> See [USAGE.md](https://github.com/Stellar-TrustBridge/trustbridge-action/blob/main/docs/USAGE.md#handling-oversized-reports) for the recommended workflow pattern.",
    "",
    "---",
    TRUSTBRIDGE_FOOTER,
    COMMENT_TRUNCATED_MARKER,
    TRUNCATION_NOTICE,
  ].join("\n");

  const noticeBytes = Buffer.byteLength(notice, "utf8");
  const budget =
    sizeLimit - Math.max(COMMENT_TRUNCATION_NOTICE_BYTES, noticeBytes);
  if (budget < 0) {
    throw new RangeError(
      `Comment size limit (${sizeLimit} bytes) is too small for the truncation notice (${noticeBytes} bytes).`,
    );
  }

  const truncated = takeUtf8PrefixAtLineBoundary(fullBody, budget);
  return truncated + notice;
}

function fitCommentBodyToLimit(body: string): string {
  if (Buffer.byteLength(body, "utf8") <= COMMENT_SIZE_LIMIT_BYTES) {
    return body;
  }

  core.info(
    "Comment body exceeds GitHub's size limit; truncating it before posting.",
  );
  return buildTruncatedCommentBody(body, "trustbridge-report.md");
}

/**
 * Write the full comment body to a workspace file so it can be uploaded as
 * a GitHub Actions artifact by a subsequent `actions/upload-artifact` step.
 *
 * Directories are created recursively if they don't exist.  Any write
 * failure is surfaced as a warning (not an error) so the action can still
 * post the truncated comment.
 *
 * @param fullBody  Full comment body to persist.
 * @param outputPath  Absolute or workspace-relative path for the output file.
 * @returns The resolved absolute path on success, `undefined` on failure.
 *
 * @internal Exported for testing.
 */
export function writeFullReport(
  fullBody: string,
  outputPath: string,
): string | undefined {
  try {
    const resolved = path.isAbsolute(outputPath)
      ? outputPath
      : path.resolve(
          process.env["GITHUB_WORKSPACE"] ?? process.cwd(),
          outputPath,
        );

    const dir = path.dirname(resolved);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(resolved, fullBody, "utf8");

    core.info(`Full validation report written to ${resolved}`);
    return resolved;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    core.warning(`Failed to write full validation report: ${message}`);
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// #322 — Comment threading / reply mode
// ---------------------------------------------------------------------------

/**
 * Explicit comment threading strategy.
 *
 * - `'sticky'` — update the existing TrustBridge comment in place (default).
 * - `'new'`    — always post a fresh top-level comment (full audit trail).
 * - `'reply'`  — post a reply to the *first* TrustBridge comment in the
 *                thread, building a chronological chain without overwriting
 *                the original summary comment.
 */
export type CommentMode = 'sticky' | 'new' | 'reply';

/**
 * Valid `CommentMode` values — used for input validation.
 */
export const VALID_COMMENT_MODES: CommentMode[] = ['sticky', 'new', 'reply'];

/**
 * Resolve the effective `CommentMode` from action inputs.
 *
 * Priority: `commentMode` input > derive from `sticky` boolean > default `'sticky'`.
 * Invalid values fall back to `'sticky'` with a warning so the action
 * never hard-fails due to a misconfigured `comment_mode`.
 */
export function resolveCommentMode(
  commentMode: string | undefined,
  sticky: boolean | undefined,
): CommentMode {
  if (commentMode) {
    const normalised = commentMode.trim().toLowerCase() as CommentMode;
    if (VALID_COMMENT_MODES.includes(normalised)) {
      return normalised;
    }
    // Invalid value — warn and fall through to default.
    core.warning(
      `Invalid comment_mode value "${commentMode}". Expected one of: ${VALID_COMMENT_MODES.join(', ')}. Falling back to "sticky".`,
    );
  }
  // Derive from legacy sticky boolean.
  if (sticky === false) return 'new';
  return 'sticky';
}

/**
 * Comment posting policy (`posting_mode` input).
 *
 * - `'post'` (default): post or update the comment.
 * - `'dry-run'`: build the comment body but skip every GitHub API call.
 * - `'off'`: skip comment posting entirely.
 *
 * Outputs are published in every mode; `comment_url` and `comment_id` stay
 * empty when nothing is posted (Issue #696).
 */
export type PostingMode = 'post' | 'dry-run' | 'off';

/** Valid `PostingMode` values — used for input validation. */
export const VALID_POSTING_MODES: PostingMode[] = ['post', 'dry-run', 'off'];

/**
 * Resolve the effective `PostingMode` from action inputs.
 *
 * Priority: `posting_mode` input > legacy `post`/`dry-run`/`off` value in
 * `comment_mode` > default `'post'`. Invalid `posting_mode` values fall back
 * to `'post'` with a warning, mirroring {@link resolveCommentMode}.
 */
export function resolvePostingMode(
  postingMode: string | undefined,
  commentMode: string | undefined,
): PostingMode {
  if (postingMode && postingMode.trim()) {
    const normalised = postingMode.trim().toLowerCase() as PostingMode;
    if (VALID_POSTING_MODES.includes(normalised)) {
      return normalised;
    }
    core.warning(
      `Invalid posting_mode value "${postingMode}". Expected one of: ${VALID_POSTING_MODES.join(', ')}. Falling back to "post".`,
    );
    return 'post';
  }
  const legacy = (commentMode ?? '').trim().toLowerCase() as PostingMode;
  if (VALID_POSTING_MODES.includes(legacy)) {
    return legacy;
  }
  return 'post';
}

export interface UpsertCommentOptions {
  /**
   * When true (default), find and update TrustBridge's previous comment on
   * the issue instead of posting a new one every run. Falls back to
   * creating a new comment when no prior comment is found, or when the
   * lookup itself fails (e.g. transient GitHub API error).
   *
   * @deprecated Prefer `commentMode` for explicit control.
   */
  sticky?: boolean;
  /**
   * Comment threading strategy (#322).
   *
   * - `'sticky'` (default): update the previous TrustBridge comment in place.
   *   Equivalent to `sticky: true`.
   * - `'new'`: always post a fresh comment for a full audit trail.
   *   Equivalent to `sticky: false`.
   * - `'reply'`: post a reply to the first TrustBridge comment in the thread
   *   (using `in_reply_to` if the API supports it, else a top-level comment
   *   that references the parent). Useful when orgs want a chronological
   *   thread without overwriting the original.
   *
   * When set, `commentMode` takes precedence over `sticky`.
   */
  commentMode?: CommentMode;
  /**
   * When true, post the comment normally even if snoozed.
   * Useful for maintainers forcing an immediate re-alert.
   */
  forceComment?: boolean;
  /**
   * Snooze window in milliseconds for suppressing duplicate failure comments.
   * When result failed and last check failed within this window, skip the
   * comment post (unless forceComment is true). Always update outputs.
   */
  snoozeWindowMs?: number;
  /**
   * Explicit issue/PR number override (e.g. from workflow_dispatch input).
   * When omitted, falls back to `resolveIssueOrPullRequestNumber(github.context.payload)`.
   */
  issueNumber?: number;
  /**
   * Optional body factory called with the existing comment body (Issue #311).
   *
   * When provided alongside `sticky: true`, `postIssueComment` fetches the
   * existing comment body (if a sticky comment is found) and passes it to
   * this factory *before* building the final comment body.  The returned
   * string is posted as the new comment body.
   *
   * Use this instead of the top-level `body` argument when the comment
   * content depends on the previous comment body — for example, to preserve
   * manually-checked onboarding checklist boxes (Issue #311) without making
   * two separate round-trips to locate the comment.
   *
   * When the factory is provided, the `body` argument to `postIssueComment`
   * is used only as a fallback (when there is no existing comment, or when
   * the factory is not called due to `sticky: false`).
   */
  bodyFactory?: (existingBody: string | undefined) => string;
}

type Octokit = ReturnType<typeof github.getOctokit>;

/**
 * Resolve the issue or pull-request number a comment should be posted to.
 *
 * `pull_request` (and `pull_request_target`) events carry the number under
 * `payload.pull_request.number`, not `payload.issue.number` — `payload.issue`
 * is only populated for `issues`/`issue_comment` events. GitHub treats every
 * PR as an issue under the hood, so the REST issues API (`createComment`,
 * `updateComment`, `listComments`) works identically for both once the
 * correct number is resolved (Issue #220).
 *
 * Only the numeric identifier is read from the payload here — never the PR
 * title/body — so this cannot leak untrusted fork-PR content into anything
 * built from the result (e.g. Horizon request URLs).
 *
 * Checks `issue` first so that `issue_comment` events on a PR (which set
 * *both* `payload.issue` and `payload.issue.pull_request`) keep resolving
 * the same way they always have.
 *
 * @internal Exported for testing.
 */
export function resolveIssueOrPullRequestNumber(
  payload: unknown,
): number | undefined {
  if (payload && typeof payload === "object") {
    const typedPayload = payload as {
      issue?: { number?: unknown };
      pull_request?: { number?: unknown };
    };
    const issueNumber = typedPayload.issue?.number;
    if (typeof issueNumber === "number") {
      return issueNumber;
    }
    const prNumber = typedPayload.pull_request?.number;
    if (typeof prNumber === "number") {
      return prNumber;
    }
  }
  return undefined;
}

/**
 * Lines that identify a TrustBridge comment (Issue #900). Each must be a
 * whole line on its own, exactly as TrustBridge writes it. See
 * docs/COMMENT_GUIDE.md#marker-format-stability.
 */
export const TRUSTBRIDGE_IDENTITY_LINES: readonly string[] = Object.freeze([
  STICKY_COMMENT_MARKER,
  STICKY_COMMENT_MARKER_LEGACY,
  TRUSTBRIDGE_FOOTER,
]);

/**
 * Returns true when a comment body matches any of the TrustBridge
 * identifiers: the current versioned sticky marker, the legacy marker
 * (pre-schema-version), or the TrustBridge footer. Matching on any of
 * these provides defense-in-depth across upgrades and accidental
 * marker drift.
 *
 * Issue #900: an identifier only counts when it is a whole line outside
 * code blocks and blockquotes. A plain substring match let another bot's
 * comment that quotes a TrustBridge marker, or embeds it in a longer HTML
 * comment such as `<!-- other-bot: <!-- trustbridge-action:sticky-comment --> -->`,
 * be picked as the sticky comment and overwritten. Other bots' own HTML
 * comment markers never match.
 */
export function isTrustBridgeComment(body: string | undefined | null): boolean {
  if (!body) return false;
  return markdownLinesOutsideCode(body).some((line) =>
    TRUSTBRIDGE_IDENTITY_LINES.includes(line),
  );
}

/**
 * Detect a revalidation slash command on an issue comment.
 *
 * Only exact `/trustbridge` prefixes are treated as commands so that unrelated
 * comments and other slash commands are ignored. The match is intentionally
 * narrow and only triggers when the command begins the comment body (allowing
 * leading whitespace, then the exact token followed by whitespace or end-of-text).
 */
export function isTrustBridgeSlashCommand(
  body: string | undefined | null,
): boolean {
  const text = (body ?? "").trimStart();
  return /^\/trustbridge(?:\s|$)/.test(text);
}

/**
 * Returns true when the issue comment came from a bot account and therefore
 * should never trigger a revalidation loop or a follow-up command.
 */
export function isBotCommentAuthor(payload: unknown): boolean {
  if (!payload || typeof payload !== "object") return false;
  const typed = payload as {
    comment?: { user?: { type?: string; login?: string } };
  };
  const user = typed.comment?.user;
  if (!user) return false;
  return (
    user.type === "Bot" || Boolean(user.login && /\[bot\]$/i.test(user.login))
  );
}

/**
 * Maximum number of comment pages (100 comments per page) to search for sticky
 * comments on high-traffic issues or discussions before capping.
 * Capping at 10 pages (1,000 comments) prevents rate limit exhaustion and
 * infinite pagination on busy threads. (Issue #226)
 */
export const MAX_STICKY_COMMENT_SEARCH_PAGES = 10;

export interface FindStickyCommentOptions {
  /** Maximum number of comment pages (100 comments per page) to search before stopping. Defaults to 10. */
  maxPages?: number;
}

interface IssueCommentGraphqlNode {
  id: string;
  databaseId?: number;
  body: string;
  author?: { login?: string | null; __typename?: string } | null;
  viewerCanUpdate?: boolean;
}

interface IssueCommentsGraphqlPage {
  repository?: {
    issue?: {
      comments?: {
        nodes: IssueCommentGraphqlNode[];
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
      };
    };
  } | null;
}

/**
 * Find TrustBridge's previous sticky comment on the issue, if any.
 *
 * Uses GraphQL pagination (100 comments per page, up to MAX_STICKY_COMMENT_SEARCH_PAGES = 10 pages)
 * to locate the marker efficiently even on busy Wave issues with hundreds of comments.
 * Falls back to REST pagination if GraphQL is unavailable or fails.
 *
 * Matches on the current versioned marker, the legacy marker, and the
 * action footer so comments posted by older releases are still eligible
 * for upsert. When GitHub supplies author/updateability metadata, a matching
 * marker is selected only when the authenticated viewer may update it and it
 * is not visibly owned by a human user. Older responses without those fields
 * retain the marker-only compatibility behavior.
 */
export async function findStickyComment(
  octokit: Octokit,
  owner: string,
  repo: string,
  issueNumber: number,
  options: FindStickyCommentOptions = {},
): Promise<number | undefined> {
  const maxPages = options.maxPages ?? MAX_STICKY_COMMENT_SEARCH_PAGES;

  // Primary: GraphQL pagination (efficiently retrieves only databaseId + body)
  if (typeof octokit.graphql === "function") {
    try {
      const query = `
        query FindTrustBridgeIssueComment($owner: String!, $repo: String!, $issueNumber: Int!, $cursor: String) {
          repository(owner: $owner, name: $repo) {
            issue(number: $issueNumber) {
              comments(first: 100, after: $cursor) {
                nodes {
                  id
                  databaseId
                  body
                  author { login __typename }
                  viewerCanUpdate
                }
                pageInfo {
                  hasNextPage
                  endCursor
                }
              }
            }
          }
        }
      `;

      let cursor: string | null = null;
      let lastMatchId: number | undefined;
      let pageCount = 0;
      let graphqlHandled = false;

      while (pageCount < maxPages) {
        pageCount++;
        const data = (await octokit.graphql(query, {
          owner,
          repo,
          issueNumber,
          cursor,
        })) as IssueCommentsGraphqlPage;

        const comments = data?.repository?.issue?.comments;
        if (!comments || !Array.isArray(comments.nodes)) {
          break;
        }

        graphqlHandled = true;

        for (const comment of comments.nodes) {
          const author = comment.author;
          const authoredByHuman = author?.__typename === 'User' &&
            Boolean(author.login && !/\[bot\]$/i.test(author.login));
          if (
            isTrustBridgeComment(comment.body) &&
            comment.viewerCanUpdate !== false &&
            !authoredByHuman
          ) {
            // databaseId is the numeric REST issue comment id
            lastMatchId = comment.databaseId;
          }
        }

        if (!comments.pageInfo.hasNextPage || !comments.pageInfo.endCursor) {
          break;
        }
        cursor = comments.pageInfo.endCursor;
      }

      if (lastMatchId !== undefined) {
        return lastMatchId;
      }
      if (graphqlHandled) {
        return undefined;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      core.debug(
        `GraphQL sticky comment search failed, falling back to REST: ${message}`,
      );
    }
  }

  // Fallback: REST pagination with page cap
  if (
    typeof octokit.paginate === "function" &&
    octokit.rest?.issues?.listComments
  ) {
    const comments = await octokit.paginate(octokit.rest.issues.listComments, {
      owner,
      repo,
      issue_number: issueNumber,
      per_page: 100,
    });
    const matches = comments.filter((comment) => {
      const author = (comment as { user?: { login?: string; type?: string } }).user;
      const authoredByHuman = author?.type === 'User' &&
        Boolean(author.login && !/\[bot\]$/i.test(author.login));
      return isTrustBridgeComment(comment.body) && !authoredByHuman;
    });
    return matches.length > 0 ? matches[matches.length - 1]!.id : undefined;
  }

  return undefined;
}

/**
 * Find TrustBridge's first (oldest) comment on the issue, if any.
 *
 * Scans comments in chronological order to find the initial TrustBridge comment
 * to thread replies under when `comment_mode: 'reply'` is used (#419).
 */
export async function findFirstTrustBridgeComment(
  octokit: Octokit,
  owner: string,
  repo: string,
  issueNumber: number,
  options: FindStickyCommentOptions = {},
): Promise<number | undefined> {
  const maxPages = options.maxPages ?? MAX_STICKY_COMMENT_SEARCH_PAGES;

  // Primary: GraphQL pagination
  if (typeof octokit.graphql === "function") {
    try {
      const query = `
        query FindFirstTrustBridgeIssueComment($owner: String!, $repo: String!, $issueNumber: Int!, $cursor: String) {
          repository(owner: $owner, name: $repo) {
            issue(number: $issueNumber) {
              comments(first: 100, after: $cursor) {
                nodes {
                  id
                  databaseId
                  body
                }
                pageInfo {
                  hasNextPage
                  endCursor
                }
              }
            }
          }
        }
      `;

      let cursor: string | null = null;
      let pageCount = 0;
      let graphqlHandled = false;

      while (pageCount < maxPages) {
        pageCount++;
        const data = (await octokit.graphql(query, {
          owner,
          repo,
          issueNumber,
          cursor,
        })) as IssueCommentsGraphqlPage;

        const comments = data?.repository?.issue?.comments;
        if (!comments || !Array.isArray(comments.nodes)) {
          break;
        }

        graphqlHandled = true;

        for (const comment of comments.nodes) {
          if (isTrustBridgeComment(comment.body)) {
            return comment.databaseId;
          }
        }

        if (!comments.pageInfo.hasNextPage || !comments.pageInfo.endCursor) {
          break;
        }
        cursor = comments.pageInfo.endCursor;
      }

      if (graphqlHandled) {
        return undefined;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      core.debug(
        `GraphQL first comment search failed, falling back to REST: ${message}`,
      );
    }
  }

  // Fallback: REST pagination
  if (
    typeof octokit.paginate === "function" &&
    octokit.rest?.issues?.listComments
  ) {
    const comments = await octokit.paginate(octokit.rest.issues.listComments, {
      owner,
      repo,
      issue_number: issueNumber,
      per_page: 100,
    });
    const match = comments.find((comment) =>
      isTrustBridgeComment(comment.body),
    );
    return match?.id;
  }

  return undefined;
}

/**
 * A posted (created or updated) REST issue comment (Issue #696).
 *
 * `id` is the numeric REST `comment_id` GitHub returned for the comment that
 * now holds the TrustBridge body — the value published as the `comment_id`
 * action output so downstream steps can chain `issues.updateComment` calls
 * without parsing `url`.
 */
export interface PostedIssueComment {
  /** `html_url` of the comment. */
  url: string | undefined;
  /** Numeric REST comment id. */
  id: number;
  /**
   * True when this post happened specifically because an active snooze
   * window on this issue just lapsed (Issue #799) — see
   * `evaluateCombinedSnoozeState`'s `snoozeExpired` flag in `src/snooze.ts`.
   * `false`/omitted for every other reason a comment was posted (first
   * failure, status flip, sticky disabled, snooze disabled, etc.).
   */
  snoozeExpired?: boolean;
}

/**
 * Post or update the TrustBridge issue comment and return the URL.
 *
 * Thin wrapper around {@link upsertIssueComment} kept for callers that only
 * need `comment_url`.
 */
export async function postIssueComment(
  token: string,
  body: string,
  options: UpsertCommentOptions = {},
): Promise<string | undefined> {
  const posted = await upsertIssueComment(token, body, options);
  return posted?.url;
}

/**
 * Post or update the TrustBridge issue comment (Issue #696).
 *
 * Returns both the comment URL and its numeric REST id, taken from the
 * `createComment` / `updateComment` response that actually wrote the body.
 * When `updateComment` fails after a successful sticky lookup the run falls
 * back to `createComment`, so the id of the stale comment is never returned.
 *
 * @returns `undefined` when there is no issue or pull-request context.
 */
export async function upsertIssueComment(
  token: string,
  body: string,
  options: UpsertCommentOptions = {},
): Promise<PostedIssueComment | undefined> {
  body = fitCommentBodyToLimit(body);

  // Resolve effective comment mode (#322): commentMode input takes precedence
  // over legacy sticky boolean.
  const effectiveMode = resolveCommentMode(
    options.commentMode,
    options.sticky,
  );
  // Map back to sticky boolean for the existing snooze/lookup machinery.
  const sticky = effectiveMode === 'sticky';
  const forceComment = options.forceComment ?? false;
  const snoozeWindowMs = options.snoozeWindowMs ?? 0;
  const context = github.context;
  // Prefer an explicitly-supplied issue number (e.g. from workflow_dispatch
  // input) over the event context payload so manual benchmark runs can
  // target a specific issue. Otherwise resolve from either an `issues` event
  // (`payload.issue.number`) or a `pull_request`/`pull_request_target` event
  // (`payload.pull_request.number`) — see resolveIssueOrPullRequestNumber (Issue #220).
  const issueNumber =
    options.issueNumber ?? resolveIssueOrPullRequestNumber(context.payload);

  if (!issueNumber) {
    core.warning(
      'No issue or pull request context found — skipping comment. Pass `issue_number` as a workflow_dispatch input or run this action on an `issues`, `pull_request`, or `pull_request_target` event.',
    );
    return undefined;
  }

  return traceCommentPost(issueNumber, 'create', async () => {
    // `github.getOctokit` defaults to `https://api.github.com` unless a
    // `baseUrl` is supplied — on GitHub Enterprise Server the runner sets
    // `GITHUB_API_URL` to the enterprise API base (e.g.
    // `https://ghes.example.com/api/v3`), which `context.apiUrl` reads.
    // Passing it explicitly here is what makes comment posting work on GHES
    // instead of silently calling the wrong (public) API host.
    const octokit = github.getOctokit(token, { baseUrl: context.apiUrl });
    const { owner, repo } = context.repo;

    let existingCommentId: number | undefined;
    let existingCommentBody: string | undefined;
    let existingCommentReactions: CommentReaction[] = [];

    if (sticky) {
      try {
        existingCommentId = await findStickyComment(octokit, owner, repo, issueNumber);

        // Fetch comment body and reactions to check snooze status (Issue #155, Issue #227)
        if (existingCommentId && snoozeWindowMs > 0 && !forceComment) {
          try {
            const commentResponse = await octokit.rest.issues.getComment({
              owner,
              repo,
              comment_id: existingCommentId,
            });
            existingCommentBody = commentResponse.data.body;
          } catch (error) {
            core.debug(`Could not fetch existing comment body for snooze check: ${error}`);
          }

          try {
            if (octokit.rest?.reactions?.listForIssueComment) {
              const reactionsResponse = await octokit.rest.reactions.listForIssueComment({
                owner,
                repo,
                comment_id: existingCommentId,
                per_page: 100,
              });
              if (Array.isArray(reactionsResponse?.data)) {
                existingCommentReactions = reactionsResponse.data as unknown as CommentReaction[];
              }
            }
          } catch (error) {
            core.debug(`Could not fetch comment reactions for snooze check: ${error}`);
          }
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        core.warning(
          `Could not look up existing TrustBridge comment, falling back to a new comment: ${message}`,
        );
      }
    }

    // Check snooze state (Issue #155, Issue #227)
    // Set when this run resumes posting specifically because an active
    // snooze window lapsed (Issue #799), so the caller can tell that apart
    // from every other reason a comment ends up being posted.
    let snoozeExpired = false;
    if (existingCommentId && snoozeWindowMs > 0 && !forceComment) {
      const lastMarker = parseSnoozeMarker(existingCommentBody);

      // Determine if current check is passing by looking at body content
      // The snooze marker we just added to body indicates 'pass' or 'fail'
      const currentPassed = body.includes('<!-- trustbridge-action:snooze:status=pass');

      const snoozeState = evaluateCombinedSnoozeState(
        currentPassed,
        lastMarker,
        existingCommentReactions,
        snoozeWindowMs,
      );
      snoozeExpired = snoozeState.snoozeExpired;

      if (snoozeState.isSnoozed) {
        // Structured audit line (Issue #908) so a suppressed update is never silent.
        logInfo(
          `Snooze window active (${Math.round((snoozeState.elapsedMs ?? 0) / 1000)}s elapsed). Suppressing comment update. Outputs remain updated.`,
          buildSnoozeSuppressionLogContext(snoozeState, snoozeWindowMs, issueNumber),
        );
        return {
          url: `https://github.com/${owner}/${repo}/issues/${issueNumber}#issuecomment-${existingCommentId}`,
          id: existingCommentId,
          snoozeExpired: false,
        };
      }
    }

    if (existingCommentId) {
      try {
        const response = await octokit.rest.issues.updateComment({
          owner,
          repo,
          comment_id: existingCommentId,
          body,
        });
        core.info(`Updated existing TrustBridge comment on issue #${issueNumber}.`);
        return { url: response.data.html_url, id: response.data.id ?? existingCommentId, snoozeExpired };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        core.warning(
          `Could not update existing TrustBridge comment (id=${existingCommentId}), falling back to a new comment: ${message}`,
        );
      }
    }

    // Reply mode (Issue #419): locate the first TrustBridge comment in the thread
    // and post a threaded reply referencing it. GitHub's issue comments REST API
    // does not support a native `in_reply_to` parameter (unlike review comments),
    // so chronological threading is achieved by linking back to the root comment.
    // If no prior TrustBridge comment exists, it falls back to creating the initial comment.
    if (effectiveMode === 'reply') {
      let parentCommentId: number | undefined;
      try {
        parentCommentId = await findFirstTrustBridgeComment(
          octokit,
          owner,
          repo,
          issueNumber,
        );
      } catch (error) {
        core.debug(`reply mode: could not find parent comment: ${error}`);
      }

      const replyBody = parentCommentId
        ? `> _Reply to [TrustBridge check #${parentCommentId}](https://github.com/${owner}/${repo}/issues/${issueNumber}#issuecomment-${parentCommentId})_\n\n${body}`
        : body;

      const response = await octokit.rest.issues.createComment({
        owner,
        repo,
        issue_number: issueNumber,
        body: replyBody,
      });

      core.info(
        `Posted TrustBridge reply comment on issue #${issueNumber}${parentCommentId ? ` (reply to #${parentCommentId})` : ''}.`,
      );
      return { url: response.data.html_url, id: response.data.id, snoozeExpired };
    }

    const response = await octokit.rest.issues.createComment({
      owner,
      repo,
      issue_number: issueNumber,
      body,
    });

    core.info(`Posted TrustBridge comment on issue #${issueNumber}.`);
    const created = { url: response.data.html_url, id: response.data.id, snoozeExpired };
    if (!sticky) return created;
    // Duplicate runs (e.g. two workflow_dispatch runs racing) can both miss
    // the sticky lookup and create a comment each. Converge on the oldest one.
    return reconcileDuplicateStickyComment(octokit, owner, repo, issueNumber, created, body);
  });
}

/**
 * Collapse duplicate sticky comments created by concurrent runs (Issue #790).
 *
 * Every racing run that created a comment re-reads the thread afterwards. If
 * an older TrustBridge comment exists, the run writes its body there and
 * deletes the comment it just created, so all runs converge on the oldest
 * comment and the issue keeps exactly one TrustBridge comment.
 *
 * Never throws: if the re-read, update, or delete fails, the freshly created
 * comment is returned unchanged and a warning is logged, so the run's
 * outputs still point at a real comment.
 *
 * @internal Exported for testing.
 */
export async function reconcileDuplicateStickyComment(
  octokit: Octokit,
  owner: string,
  repo: string,
  issueNumber: number,
  created: PostedIssueComment,
  body: string,
): Promise<PostedIssueComment> {
  let canonicalId: number | undefined;
  try {
    canonicalId = await findFirstTrustBridgeComment(octokit, owner, repo, issueNumber);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    core.warning(`Could not re-check for duplicate TrustBridge comments on issue #${issueNumber}: ${message}`);
    return created;
  }
  if (canonicalId === undefined || canonicalId === created.id) return created;

  let canonical: PostedIssueComment;
  try {
    const updated = await octokit.rest.issues.updateComment({
      owner,
      repo,
      comment_id: canonicalId,
      body,
    });
    canonical = { url: updated.data.html_url, id: updated.data.id ?? canonicalId, snoozeExpired: created.snoozeExpired };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    core.warning(
      `Duplicate TrustBridge comment detected on issue #${issueNumber} but the original (id=${canonicalId}) could not be updated; keeping comment id=${created.id}: ${message}`,
    );
    return created;
  }

  try {
    await octokit.rest.issues.deleteComment({ owner, repo, comment_id: created.id });
    core.info(
      `Removed duplicate TrustBridge comment id=${created.id} on issue #${issueNumber}; updated original id=${canonicalId}.`,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    core.warning(
      `Could not delete duplicate TrustBridge comment id=${created.id} on issue #${issueNumber} (needs issues: write): ${message}`,
    );
  }
  return canonical;
}

// ---------------------------------------------------------------------------
// GitHub Discussions comment path (Issue #221)
//
// Discussion events carry a GraphQL node id (e.g. "DIC_...") instead of an
// issue number. The REST issues API 404s on a discussion node id — or, worse,
// comments on the wrong issue when the id happens to be numeric. TrustBridge
// therefore posts discussion comments exclusively through the GraphQL
// `addDiscussionComment` / `updateDiscussionComment` mutations and never falls
// back to the REST issues API for discussion events.
// ---------------------------------------------------------------------------

/**
 * Extract the GitHub Discussion node id from an event payload, if present.
 *
 * Discussion webhook events (`discussion`, `discussion_comment`) embed the
 * discussion under `payload.discussion.node_id`. Returns `undefined` for
 * non-discussion events so callers can route between the issue (REST) and
 * discussion (GraphQL) comment paths.
 *
 * @internal Exported for testing.
 */
export function resolveDiscussionNodeId(payload: unknown): string | undefined {
  if (payload && typeof payload === "object") {
    const discussion = (payload as { discussion?: { node_id?: unknown } })
      .discussion;
    const nodeId = discussion?.node_id;
    if (typeof nodeId === "string" && nodeId.trim()) {
      return nodeId.trim();
    }
  }
  return undefined;
}

/**
 * The discussion comment that triggered a `discussion_comment` event, as
 * needed to thread TrustBridge's reply (Issue #472).
 *
 * - `nodeId`: GraphQL node id of the triggering comment.
 * - `isReply`: true when the triggering comment is itself a reply
 *   (`comment.parent_id` is set). GitHub Discussions allow only one level of
 *   replies, so the reply must then target the triggering comment's parent.
 *
 * Returns `undefined` for events without a comment (e.g. `discussion`),
 * where TrustBridge posts a top-level comment.
 *
 * @internal Exported for testing.
 */
export function resolveDiscussionCommentTarget(
  payload: unknown,
): { nodeId: string; isReply: boolean } | undefined {
  if (payload && typeof payload === "object") {
    const comment = (payload as { comment?: { node_id?: unknown; parent_id?: unknown } }).comment;
    const nodeId = comment?.node_id;
    if (typeof nodeId === "string" && nodeId.trim()) {
      return {
        nodeId: nodeId.trim(),
        isReply: comment?.parent_id !== undefined && comment?.parent_id !== null,
      };
    }
  }
  return undefined;
}

export interface UpsertDiscussionCommentOptions extends UpsertCommentOptions {
  /**
   * Explicit discussion node id (e.g. "DIC_kw..."). When omitted, the id is
   * resolved from `github.context.payload.discussion.node_id`.
   */
  discussionId?: string;
  /**
   * Node id of the top-level discussion comment to reply under (Issue #472).
   * When omitted, it is resolved from a `discussion_comment` event payload:
   * the triggering comment, or its parent when it is itself a reply. Other
   * events post a top-level comment.
   */
  replyToId?: string;
}

interface DiscussionCommentNode {
  id: string;
  body: string;
  reactions?: {
    nodes?: CommentReaction[];
  };
}

interface DiscussionCommentsPage {
  node: {
    comments: {
      nodes: DiscussionCommentNode[];
      pageInfo: { hasNextPage: boolean; endCursor: string | null };
    };
  } | null;
}

interface DiscussionCommentMutationResult {
  updateDiscussionComment?: { comment: { url: string } };
  addDiscussionComment?: { comment: { url: string } };
}

/**
 * Find TrustBridge's previous sticky comment on a discussion, if any.
 *
 * Paginates through every discussion comment (100 per page) so the marker is
 * found even on high-traffic threads — same semantics as `findStickyComment`
 * for issues. Matches on the current versioned marker, the legacy marker, and
 * the action footer so comments posted by older releases are still eligible
 * for upsert.
 */
export async function findStickyDiscussionComment(
  octokit: Octokit,
  discussionId: string,
  options: FindStickyCommentOptions & { replyToId?: string } = {},
): Promise<DiscussionCommentNode | undefined> {
  const maxPages = options.maxPages ?? MAX_STICKY_COMMENT_SEARCH_PAGES;
  // When threading (Issue #472), search the replies of the thread's top-level
  // comment so each thread keeps its own sticky comment.
  const selection = options.replyToId
    ? '... on DiscussionComment {\n          comments: replies(first: 100, after: $cursor) {'
    : '... on Discussion {\n          comments(first: 100, after: $cursor) {';
  const query = `
    query FindTrustBridgeDiscussionComment($discussionId: ID!, $cursor: String) {
      node(id: $discussionId) {
        ${selection}
            nodes {
              id
              body
              reactions(first: 100) {
                nodes {
                  content
                  createdAt
                  user {
                    login
                  }
                }
              }
            }
            pageInfo {
              hasNextPage
              endCursor
            }
          }
        }
      }
    }
  `;

  let cursor: string | null = null;
  let lastMatch: DiscussionCommentNode | undefined;
  let pageCount = 0;

  while (pageCount < maxPages) {
    pageCount++;
    const data = (await octokit.graphql(query, {
      discussionId: options.replyToId ?? discussionId,
      cursor,
    })) as DiscussionCommentsPage;

    const comments = data?.node?.comments;
    if (!comments) {
      // Discussion was deleted or the token cannot read it — stop paginating.
      break;
    }

    for (const comment of comments.nodes) {
      if (isTrustBridgeComment(comment.body)) {
        // Use the last matching comment so that if multiple TrustBridge
        // comments exist (e.g. sticky was toggled off then on), we upsert
        // the most recent one.
        lastMatch = comment;
      }
    }

    if (!comments.pageInfo.hasNextPage || !comments.pageInfo.endCursor) {
      break;
    }
    cursor = comments.pageInfo.endCursor;
  }

  return lastMatch;
}

/**
 * Resolve the top-level comment a reply should thread under for a
 * `discussion_comment` event (Issue #472).
 *
 * A top-level triggering comment is used directly. When the triggering
 * comment is itself a reply, its parent is looked up via GraphQL (`replyTo`),
 * because GitHub rejects replies to replies. If that lookup fails, the reply
 * falls back to a top-level comment rather than failing the run.
 */
async function resolveDiscussionReplyToId(
  octokit: Octokit,
  payload: unknown,
): Promise<string | undefined> {
  const target = resolveDiscussionCommentTarget(payload);
  if (!target) return undefined;
  if (!target.isReply) return target.nodeId;

  try {
    const data = (await octokit.graphql(
      `query TrustBridgeDiscussionReplyParent($commentId: ID!) {
        node(id: $commentId) {
          ... on DiscussionComment { replyTo { id } }
        }
      }`,
      { commentId: target.nodeId },
    )) as { node?: { replyTo?: { id?: string } | null } | null };
    const parentId = data?.node?.replyTo?.id;
    if (parentId) return parentId;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    core.warning(
      `Could not resolve the parent thread of discussion comment ${target.nodeId}, posting a top-level comment instead: ${message}`,
    );
    return undefined;
  }
  core.warning(
    `Discussion comment ${target.nodeId} has no resolvable parent thread; posting a top-level comment instead.`,
  );
  return undefined;
}

/**
 * Post (or sticky-upsert) a TrustBridge comment on a GitHub Discussion via
 * the GraphQL API.
 *
 * Discussion events have a node id, not an issue number, so this path never
 * touches the REST issues API. When `sticky` is enabled the previous
 * TrustBridge comment on the discussion is updated in place via
 * `updateDiscussionComment`; otherwise a new comment is created via
 * `addDiscussionComment`.
 *
 * On `discussion_comment` events the comment is threaded under the triggering
 * comment's top-level thread (`replyToId`), and the sticky lookup is scoped to
 * that thread's replies (Issue #472).
 *
 * Requires `discussions: write` permission on the workflow token (documented
 * in docs/USAGE.md). A missing permission surfaces as a GraphQL mutation
 * error, which the caller is expected to catch and downgrade to a warning —
 * comment posting must never fail the run.
 *
 * @returns The URL of the created/updated discussion comment, or `undefined`
 *          when there is no discussion context in the event payload.
 */
export async function postDiscussionComment(
  token: string,
  body: string,
  options: UpsertDiscussionCommentOptions = {},
): Promise<string | undefined> {
  body = fitCommentBodyToLimit(body);

  const sticky = resolveCommentMode(options.commentMode, options.sticky) === 'sticky';
  const forceComment = options.forceComment ?? false;
  const snoozeWindowMs = options.snoozeWindowMs ?? 0;
  const context = github.context;
  const discussionId =
    options.discussionId ?? resolveDiscussionNodeId(context.payload);

  if (!discussionId) {
    core.warning(
      "No discussion context found — skipping comment. Run this action on a `discussion` event (the payload must include discussion.node_id).",
    );
    return undefined;
  }

  const proxyOpts2 = getOctokitProxyOptions(context.apiUrl);
  const octokit = github.getOctokit(token, { baseUrl: context.apiUrl, ...proxyOpts2 });

  const replyToId =
    options.replyToId ??
    (await resolveDiscussionReplyToId(octokit, context.payload));

  let existingComment: DiscussionCommentNode | undefined;
  if (sticky) {
    try {
      existingComment = await findStickyDiscussionComment(
        octokit,
        discussionId,
        { replyToId },
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      core.warning(
        `Could not look up existing TrustBridge discussion comment, falling back to a new comment: ${message}`,
      );
    }
  }

  // Check snooze state (Issue #155, Issue #227) — mirrors the issue-comment path.
  if (existingComment && snoozeWindowMs > 0 && !forceComment) {
    const lastMarker = parseSnoozeMarker(existingComment.body);
    const currentPassed = body.includes(
      "<!-- trustbridge-action:snooze:status=pass",
    );
    const snoozeState = evaluateCombinedSnoozeState(
      currentPassed,
      lastMarker,
      existingComment.reactions?.nodes,
      snoozeWindowMs,
    );

    if (snoozeState.isSnoozed) {
      logInfo(
        `Snooze window active (${Math.round((snoozeState.elapsedMs ?? 0) / 1000)}s elapsed). Suppressing discussion comment update. Outputs remain updated.`,
        buildSnoozeSuppressionLogContext(snoozeState, snoozeWindowMs),
      );
      return undefined;
    }
  }

  if (existingComment) {
    try {
      const data = (await octokit.graphql(
        `mutation UpdateTrustBridgeDiscussionComment($commentId: ID!, $body: String!) {
          updateDiscussionComment(input: { commentId: $commentId, body: $body }) {
            comment { id url }
          }
        }`,
        { commentId: existingComment.id, body },
      )) as DiscussionCommentMutationResult;
      const url = data.updateDiscussionComment?.comment.url;
      core.info(
        `Updated existing TrustBridge comment on discussion ${discussionId}.`,
      );
      return url;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      core.warning(
        `Could not update existing TrustBridge discussion comment (id=${existingComment.id}), falling back to a new comment: ${message}`,
      );
    }
  }

  const data = (await octokit.graphql(
    `mutation AddTrustBridgeDiscussionComment($discussionId: ID!, $body: String!, $replyToId: ID) {
      addDiscussionComment(input: { discussionId: $discussionId, body: $body, replyToId: $replyToId }) {
        comment { id url }
      }
    }`,
    { discussionId, body, replyToId: replyToId ?? null },
  )) as DiscussionCommentMutationResult;

  core.info(
    replyToId
      ? `Posted TrustBridge reply in thread ${replyToId} on discussion ${discussionId}.`
      : `Posted TrustBridge comment on discussion ${discussionId}.`,
  );
  return data.addDiscussionComment?.comment.url;
}
