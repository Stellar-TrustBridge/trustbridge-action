import { resolveOutboundFetch } from './proxy';
import {
  HorizonAccount,
  findTrustlineBalance,
  getAssetBalance,
  getNativeBalance,
  hasTrustline,
  getTrustlineLimit,
  isCreditBalance,
  isTrustlineAuthorized,
  parseHorizonBalance,
} from "./horizon";
import { getAssetClawbackStatus, classifyAssetIssuer, isSorobanContractIssuer, normalizeAssetCode, resolveIssuerAuthFlagVerdict, type AssetIssuerKind } from "./assets";
import { escapeMarkdownInline, inlineCode } from "./markdown";
import {
  buildChangeTrustLink,
  buildLobstrLink,
  canonicalHorizonUrl,
  inferStellarNetwork,
  inferStellarNetworkPreset,
  oppositeNetwork,
  STELLAR_NETWORK_PRESETS,
  StellarNetwork,
} from './links';
import { globalMetrics } from './metrics';
import { getStrings } from './i18n';
import { UnauthorizedTrustlinePolicy } from './inputs';
import { validateContractAddress, validateHorizonUrl } from './validation';
import { type ReasonCode } from './reasonCodes';

/** Stellar public network base reserve per ledger entry (XLM). */
export const STELLAR_BASE_RESERVE_XLM = 0.5;

/** Minimum balance required to activate a new account (XLM). */
export const STELLAR_MIN_ACCOUNT_BALANCE_XLM = 1;

/**
 * SEP-0001 home domain check mode.
 *
 * - `"warn"`  (default) — a missing or mismatched home domain records a metrics tag and
 *   adds an informational check row but does NOT set `valid = false`.
 * - `"strict"` — a missing or mismatched home domain sets `valid = false` and blocks
 *   payout automation, matching the behaviour of other hard checks.
 */
export type HomeDomainCheckMode = "warn" | "strict";

/**
 * Claimable-balance policy (Issue #260).
 *
 * - `"ignore"` - funded means Horizon account exists; claimable balances do not affect funded.
 * - `"count"` - unfunded accounts with claimable balances surface an informational hint.
 */
export type ClaimableBalancePolicy = "ignore" | "count";

/**
 * Whether an account snapshot contains any `claimable_balance_id` entries.
 *
 * @deprecated Horizon's `/accounts/{id}` balances never contain claimable
 * balances, so this always returns false for real Horizon responses. The
 * `count` policy uses `fetchClaimableBalanceCount` (horizon.ts), which queries
 * `/claimable_balances?claimant=`, and passes the result in as
 * `CheckConfig.claimableBalanceCount` (Issue #1086).
 */
export function hasClaimableBalances(account: HorizonAccount): boolean {
  return account.balances.some((b) => b.asset_type === "claimable_balance_id");
}

/** @deprecated See {@link hasClaimableBalances}; use `fetchClaimableBalanceCount`. */
export function countClaimableBalances(account: HorizonAccount): number {
  return account.balances.filter((b) => b.asset_type === "claimable_balance_id")
    .length;
}

export interface CheckConfig {
  assetCode: string;
  assetIssuer: string;
  minXlmReserve: number;
  minTrustlineLimit?: number; // Optional minimum trustline limit (Issue #140)
  /** Optional minimum balance for the configured asset (Issue #112). */
  minAssetBalance?: string | number;
  horizonUrl?: string;
  /**
   * `stellar_toml_fetch_enabled`: fetch https://{home_domain}/.well-known/stellar.toml
   * through the SSRF gate after the on-chain home_domain check. The on-chain
   * check runs regardless of this flag.
   */
  stellarTomlFetchEnabled?: boolean;
  /** `stellar_toml_cache_ttl_ms`: TTL for cached stellar.toml bodies. */
  stellarTomlCacheTtlMs?: number;
  /** `stellar_toml_hash_pin`: `algorithm:hex` pin for the stellar.toml body. */
  stellarTomlHashPin?: string;
  /** How to treat a trustline that exists but is not yet authorized by the issuer. Default: "warn". */
  unauthorizedTrustlinePolicy?: UnauthorizedTrustlinePolicy;
  /** When true, a clawback-enabled trustline fails the check instead of only warning. Default: false. */
  clawbackStrictMode?: boolean;

  // ---------------------------------------------------------------------------
  // Skip-when-label gate (Issue #981)
  // ---------------------------------------------------------------------------

  /**
   * Label names (comma-separated or array) that short-circuit all checks when
   * present on the triggering issue or PR. When any of the configured labels is
   * found in `activeLabels`, the entire validation run is skipped and the
   * summary reports why exactly once per run — no silent greenwash.
   *
   * Example: `skipWhenLabel: ['wave:skip', 'maintenance']` stops validation
   * for issues/PRs tagged with either label.
   */
  skipWhenLabel?: string | string[];

  // ---------------------------------------------------------------------------
  // SEP-0001 home domain check (optional, off by default)
  // ---------------------------------------------------------------------------

  /**
   * When true, TrustBridge fetches the issuer account from Horizon and
   * inspects the `home_domain` field.  Off by default so existing USDC
   * workflows are unaffected.
   */
  homeDomainCheckEnabled?: boolean;

  /**
   * The domain string that the issuer's on-chain `home_domain` must match
   * exactly (case-insensitive).  When omitted the check only verifies that
   * *some* home domain is set (non-empty).
   *
   * Example: `"centre.io"` for mainnet USDC.
   */
  expectedHomeDomain?: string;

  /**
   * Controls whether a home-domain failure blocks the overall `valid` flag.
   * Defaults to `"warn"` so the check is informational unless explicitly
   * tightened.
   */
  homeDomainCheckMode?: HomeDomainCheckMode;

  // ---------------------------------------------------------------------------
  // Ledger lag / freshness guard (Issue #107 — optional, off by default)
  // ---------------------------------------------------------------------------

  /**
   * When true, TrustBridge fetches the Horizon root endpoint before the
   * account check and compares `history_latest_ledger_closed_at` against
   * the current wall-clock time.  Off by default so existing workflows are
   * unaffected.
   */
  checkLedgerFreshness?: boolean;

  /**
   * Maximum allowed lag in seconds between the latest ledger close time and
   * the current wall clock before the freshness guard fires.
   * Defaults to 60 s (≈ 5–6 Stellar ledger close cycles).
   */
  maxLedgerLagSeconds?: number;

  /**
   * When `true` a stale ledger response sets `valid = false` and (when
   * `fail_on_missing` is also true) fails the workflow step.
   * When `false` (default / "warn") the result is informational only —
   * a warning row is added to the checks table and metrics are emitted but
   * the overall `valid` flag is unaffected.
   */
  ledgerFreshnessFailOnStale?: boolean;

  // ---------------------------------------------------------------------------
  // Claimable-balance-aware funded definition (Issue #260)
  // ---------------------------------------------------------------------------
  /**
   * How to treat claimable balances when determining `funded` status.
   *
   * - `”ignore”` (default) - funded = Horizon account exists (200). Claimable
   *   balances are ignored; an address with only claimable balances still shows
   *   “not found / unfunded”. No extra Horizon request is made.
   * - `”count”` - when the account is 404, TrustBridge also checks
   *   `GET /claimable_balances?claimant=address` (1 extra request, capped at
   *   5s). If claimable balances exist, the comment notes them but `accountFunded`
   *   remains false and `valid` is not set true unless documented. This is
   *   informational only and never auto-claims.
   *
   * Default `”ignore”` matches today’s behavior and avoids extra request budget.
   * Empty claimables (0) are treated as no hint in either mode.
   */
  claimableBalancePolicy?: ClaimableBalancePolicy;
  /**
   * Claimable balances where the address is a claimant, as returned by
   * `fetchClaimableBalanceCount` (capped at 5). The caller fetches it once,
   * only when `claimableBalancePolicy` is `count` (Issue #1086). Undefined or
   * 0 means no claimable-balance hint.
   */
  claimableBalanceCount?: number;
}

// ---------------------------------------------------------------------------
// #144 — Cross-network detection
// ---------------------------------------------------------------------------

/**
 * Hint passed in from the caller when a 404 is received to indicate that the
 * same address was found active on a **different** network (e.g. the address
 * exists on testnet but the workflow is pointed at mainnet Horizon, or vice
 * versa).
 *
 * When present, unfunded/not-found error messages are augmented with a clear
 * cross-network remediation so contributors understand they need to either
 * fund on the correct network or switch `horizon_url`.
 */
export interface NetworkMismatchHint {
  /** Network the configured Horizon URL resolves to. */
  configuredNetwork: StellarNetwork;
  /** Network on which the address *was* found active. */
  activeOnNetwork: StellarNetwork;
}

/**
 * Detect whether a Stellar address that returned 404 on the primary Horizon
 * URL is actually active on the opposite network.
 *
 * Returns a `NetworkMismatchHint` when a mismatch is confirmed, or
 * `undefined` when there is no evidence of a mismatch (either no cross-check
 * was performed or the address is genuinely unfunded everywhere).
 *
 * Deterministic heuristics (Issue #266):
 * - 404 primary + 200 alt (public→testnet OR testnet→public) => hint, clear
 *   comment with both canonical URLs and horizon_url guidance.
 * - 404 primary + 404 alt => no hint (genuinely unfunded everywhere).
 * - alt returns non-200/404 (503, 429, etc.) or network error/timeout => no hint.
 * - Alt URL is SSRF-validated via `validateHorizonUrl`; blocked URLs => no hint.
 * - Canonical opposite URLs (https://horizon.stellar.org ↔ https://horizon-testnet.stellar.org)
 *   are allowlisted and safe to probe even when `allow_cross_network_fallback` is false.
 *   Arbitrary fallback URLs are NEVER probed here — that is gated in `horizon.ts` via
 *   `allowCrossNetworkFallback`. This keeps probing deterministic and bounded.
 *
 * @param configuredHorizonUrl  The `horizon_url` input value.
 * @param stellarAddress        The 56-char G-address that returned 404.
 * @param fetchFn               Optional injected fetch (for testing).
 */
export async function detectNetworkMismatch(
  configuredHorizonUrl: string,
  stellarAddress: string,
  fetchFn?: (url: string, init?: RequestInit) => Promise<{ status: number }>,
): Promise<NetworkMismatchHint | undefined> {
  const configuredNetwork = inferStellarNetwork(configuredHorizonUrl);
  const altNetwork = oppositeNetwork(configuredNetwork);
  const altHorizonUrl = canonicalHorizonUrl(altNetwork);
  // SSRF guard: canonical URLs are known-good, but validate anyway so a
  // future change that returns a private/loopback URL cannot be probed.
  const ssrfCheck = validateHorizonUrl(altHorizonUrl, "alt_horizon_url", {
    allowHttp: true,
  });
  if (!ssrfCheck.valid) {
    return undefined;
  }
  const checkUrl = `${altHorizonUrl}/accounts/${stellarAddress}`;

  try {
    const fetcher =
      fetchFn ?? resolveOutboundFetch();
    const response = await fetcher(checkUrl, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(5000),
    });

    // Deterministic: only 200 is a positive mismatch signal. 404 => genuinely unfunded.
    // Any other status (503, 429, 500, etc.) is treated as "no evidence" to avoid
    // false positives when the opposite Horizon is temporarily unavailable.
    if (response.status === 200) {
      return { configuredNetwork, activeOnNetwork: altNetwork };
    }
    return undefined;
  } catch {
    // Network error or timeout — can't determine, so no hint
    return undefined;
  }
}

/**
 * Build the deterministic cross-network mismatch detail string used in the
 * `Account funded` check. Centralized so both directions (public↔testnet) use
 * the identical format and are tested deterministically.
 */
export function buildNetworkMismatchDetail(
  stellarAddress: string,
  hint: NetworkMismatchHint,
): string {
  const safeAddress = inlineCode(stellarAddress);
  const configuredUrl = canonicalHorizonUrl(hint.configuredNetwork);
  const altUrl = canonicalHorizonUrl(hint.activeOnNetwork);
  const strings = getStrings('en');
  return (
    `Account ${safeAddress} was **not found** on the **${hint.configuredNetwork}** network` +
    ` (${configuredUrl}) but **is active on ${hint.activeOnNetwork}** (${altUrl}).` +
    ` ${strings.networkMismatchDetected} ${strings.networkMismatchConfiguredNetwork}` +
    ` **${hint.configuredNetwork}** (${configuredUrl}). ${strings.networkMismatchActiveNetwork}` +
    ` **${hint.activeOnNetwork}** (${altUrl}). ${strings.networkMismatchFix}` +
    ` ${strings.networkMismatchUpdateUrl}`
  );
}

export interface CheckResultItem {
  passed: boolean;
  label: string;
  detail: string;
}

export interface SponsorshipInfo {
  /** Number of accounts this account is sponsoring (num_sponsoring from Horizon). */
  numSponsoring: number;
  /** Number of accounts sponsoring this account (num_sponsored from Horizon). */
  numSponsored: number;
}

export interface ValidationResult {
  valid: boolean;
  accountFunded: boolean;
  trustlineExists: boolean;
  /** Authorization state of the matched trustline, or undefined if not applicable (no trustline, or issuer field absent). */
  trustlineAuthorized?: boolean;
  /** Whether the matched trustline has clawback enabled, or undefined if not applicable. */
  clawbackEnabled?: boolean;
  /**
   * Effective `unauthorized_trustline_policy` observed for this run
   * (Issue #729). Renderers (comment, SARIF) use it to pick policy-specific
   * wording and severity instead of re-deriving the policy from a check
   * detail string. `warn` is the default when the input is unset.
   */
  unauthorizedTrustlinePolicy?: "fail" | "warn" | "ignore";
  xlmBalance: string;
  xlmReserveMet: boolean;
  /** Current balance of the configured asset (or `'0'` / `'unknown'` on error paths). */
  assetBalance?: string;
  /** True when `minAssetBalance` is unset/zero, or the asset balance meets the floor. */
  assetBalanceMet?: boolean;
  trustlineLimit?: string; // Actual trustline limit for the asset (Issue #140)
  checks: CheckResultItem[];
  remediation?: string;
  /** Machine-readable failure reason for gating / metrics. Frozen catalog: src/reasonCodes.ts. */
  reasonCode?: ReasonCode;
  /**
   * Issuer flavour of the configured asset (Issue #730). `soroban-contract`
   * means `asset_issuer` is a Stellar Asset Contract id (C-address), so the
   * classic Horizon trustline path cannot confirm the balance and the comment
   * labels the row accordingly. Defaults to `classic` for G-address issuers.
   */
  assetIssuerKind?: AssetIssuerKind;
  networkPassphraseMismatch?: NetworkPassphraseMismatch;
  /** Precomputed failed check labels (stable snake_case codes). */
  failedCheckLabels?: string[];
  /** CAP-0033 sponsorship counts from the Horizon account snapshot. */
  sponsorshipInfo?: SponsorshipInfo;
  /** Populated when the reserve was computed from a real account (not the unfunded/error paths). */
  reserveRequirement?: ReserveRequirement;
  /**
   * SEP-0001 home domain check result. Only populated when
   * `config.homeDomainCheckEnabled` is true.
   */
  homeDomainCheck?: HomeDomainCheckResult;
  /**
   * Ledger freshness / lag check result. Only populated when
   * `config.checkLedgerFreshness` is true.
   */
  ledgerFreshnessResult?: LedgerFreshnessCheckResult;
  /**
   * Claimable balance info (Issue #260). Only populated when the account was
   * fetched and the policy is observed. Informational only — does not affect
   * `accountFunded` when policy is `ignore` (default).
   */
  claimableBalanceCount?: number;
  hasClaimableBalances?: boolean;
  /**
   * True when the run short-circuited because the Horizon circuit breaker was
   * open, so no account checks were actually performed (Issue #434).
   *
   * PII-safe by construction: it carries no account data, address, or balance,
   * only the fact that the breaker tripped. The sticky comment renders a
   * localized "circuit breaker open" banner from this flag so a resilience
   * safeguard is never mistaken for an account-level failure.
   */
  circuitOpen?: boolean;
}

export interface NetworkPassphraseMismatch {
  expectedPassphrase: string;
  actualPassphrase: string;
  message: string;
}

export async function detectPassphraseMismatch(
  horizonUrl: string,
  configuredPassphrase: string,
  fetchPassphrase: () => Promise<string>,
): Promise<NetworkPassphraseMismatch | undefined> {
  const expected = configuredPassphrase.trim() ||
    STELLAR_NETWORK_PRESETS[inferStellarNetworkPreset(horizonUrl)].networkPassphrase;
  try {
    const actual = (await fetchPassphrase()).trim();
    if (actual === expected) return undefined;
    const expectedNetwork = expected.toLowerCase().includes('test') ? 'testnet' : 'public';
    const actualNetwork = actual.toLowerCase().includes('test') ? 'testnet' : 'public';
    const display = (value: string): string => value.length > 160 ? `${value.slice(0, 157)}...` : value;
    return {
      expectedPassphrase: configuredPassphrase.trim() || expected,
      actualPassphrase: actual,
      message: `Network passphrase mismatch: configured ${expectedNetwork} (${display(expected)}) but Horizon reports ${actualNetwork} (${display(actual)}). This can cause account lookups to return 404 errors; make sure horizon_url and network_passphrase match.`,
    };
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// SEP-0001 home domain check types and helper
// ---------------------------------------------------------------------------

/**
 * Outcome of a single SEP-0001 home domain alignment check against an
 * issuer account returned by Horizon.
 *
 * Metric tags emitted:
 *  - `home_domain_valid`   when `outcome === "valid"`
 *  - `home_domain_missing` when `outcome === "missing"`
 *  - `home_domain_mismatch` when `outcome === "mismatch"`
 *  - `home_domain_skipped` when the check is disabled
 */
export type HomeDomainOutcome = "valid" | "missing" | "mismatch" | "skipped";

export interface HomeDomainCheckResult {
  /** Classified outcome. */
  outcome: HomeDomainOutcome;
  /**
   * The actual `home_domain` value on the issuer account, or `undefined`
   * when Horizon did not expose it.
   */
  actualHomeDomain?: string;
  /**
   * The domain that was required (from `config.expectedHomeDomain`).
   * Undefined means "any non-empty value is acceptable".
   */
  expectedHomeDomain?: string;
  /**
   * Human-readable summary safe to embed in a Markdown comment.
   * All dynamic values are escaped before being set here.
   */
  detail: string;
  /**
   * When the check mode is `"strict"` and the outcome is not `"valid"`,
   * this flag is true to indicate the failure should block `valid`.
   */
  blocksValid: boolean;
}

/**
 * Evaluate the issuer's SEP-0001 home domain alignment against the
 * fetched Horizon account data.
 *
 * This is a **pure, synchronous** function — it only inspects the
 * `home_domain` field already present on the `HorizonAccount` object.
 * Full SEP-0001 HTTP stellar.toml fetching and signature verification
 * are explicitly out of scope (see docs/SEP0001_HOME_DOMAIN.md). If that
 * fetch is added later, it must use a redirect-limited, HTTPS-only, SSRF-safe
 * wrapper that re-validates every redirect hop before following it.
 *
 * @param issuerAccount  The Horizon account for the asset issuer (not the
 *                       recipient wallet). May be `null` when Horizon did
 *                       not return the issuer account.
 * @param config         The current `CheckConfig` (reads
 *                       `expectedHomeDomain` and `homeDomainCheckMode`).
 * @returns              A `HomeDomainCheckResult` describing the outcome.
 */
export function evaluateHomeDomain(
  issuerAccount: HorizonAccount | null,
  config: CheckConfig,
): HomeDomainCheckResult {
  const mode: HomeDomainCheckMode = config.homeDomainCheckMode ?? "warn";
  const expected = config.expectedHomeDomain?.trim().toLowerCase();

  // No issuer account available — treat the same as missing.
  if (!issuerAccount) {
    return {
      outcome: "missing",
      expectedHomeDomain: config.expectedHomeDomain,
      detail: 'Issuer account data was not available from Horizon — home domain could not be verified.',
      blocksValid: mode === 'strict',
    };
  }

  const rawDomain = issuerAccount.home_domain?.trim() ?? "";

  if (!rawDomain) {
    const detail = expected
      ? `Issuer account has no \`home_domain\` set on-chain (expected \`${escapeMarkdownInline(config.expectedHomeDomain!)}\`).`
      : "Issuer account has no `home_domain` set on-chain.";
    return {
      outcome: "missing",
      actualHomeDomain: undefined,
      expectedHomeDomain: config.expectedHomeDomain,
      detail,
      blocksValid: mode === "strict",
    };
  }

  if (expected && rawDomain.toLowerCase() !== expected) {
    return {
      outcome: "mismatch",
      actualHomeDomain: rawDomain,
      expectedHomeDomain: config.expectedHomeDomain,
      detail: `Issuer \`home_domain\` is \`${escapeMarkdownInline(rawDomain)}\` but \`${escapeMarkdownInline(config.expectedHomeDomain!)}\` was expected.`,
      blocksValid: mode === "strict",
    };
  }

  return {
    outcome: "valid",
    actualHomeDomain: rawDomain,
    expectedHomeDomain: config.expectedHomeDomain,
    detail: `Issuer \`home_domain\` is \`${escapeMarkdownInline(rawDomain)}\` ✓`,
    blocksValid: false,
  };
}

/**
 * Remediation step for a blocking (strict-mode) home domain failure (Issue
 * #708). Missing and mismatched domains need different fixes, so the text
 * distinguishes them. All dynamic values are escaped for Markdown.
 */
export function homeDomainRemediation(
  check: HomeDomainCheckResult,
  config: CheckConfig,
): string {
  const issuer = inlineCode(config.assetIssuer);
  if (check.outcome === "mismatch") {
    return (
      `The asset issuer ${issuer} has on-chain \`home_domain\` \`${escapeMarkdownInline(check.actualHomeDomain ?? "")}\`, ` +
      `but \`expected_home_domain\` is \`${escapeMarkdownInline(check.expectedHomeDomain ?? "")}\` ` +
      `(\`home_domain_check_mode: strict\`). Confirm you are paying out the intended asset, ask the issuer to correct ` +
      `its home domain with a Set Options operation, or update \`expected_home_domain\`.`
    );
  }
  return (
    `The asset issuer ${issuer} has no verifiable on-chain \`home_domain\` (\`home_domain_check_mode: strict\`). ` +
    `Ask the issuer to set its home domain with a Set Options operation, or set \`home_domain_check_mode: warn\` ` +
    `to report this without failing.`
  );
}

// ---------------------------------------------------------------------------
// Ledger freshness check result type (Issue #107)
// ---------------------------------------------------------------------------

/**
 * Thin wrapper around `FreshnessCheckResult` from `freshness.ts` that adds
 * the information needed by comment rendering and the checks table.
 *
 * - `status`          — 'ok' | 'stale' | 'unknown'
 * - `lagSeconds`      — measured lag, or null when unavailable
 * - `latestLedger`    — latest ledger sequence, or null
 * - `message`         — human-readable detail line (safe for Markdown comment)
 * - `blocksValid`     — true when `ledgerFreshnessFailOnStale=true` AND the node is not provably
 *                       fresh (status 'stale' or 'unknown'; unknown fails closed)
 */
export interface LedgerFreshnessCheckResult {
  fresh?: boolean;
  status: "ok" | "stale" | "unknown";
  lagSeconds: number | null;
  latestLedger: number | null;
  message: string;
  blocksValid?: boolean;
}

const STELLAR_ADDRESS_REGEX = /^G[A-Z2-7]{55}$/;

/** Matches bare G-addresses embedded in free-form text (issue bodies, comments). */
const STELLAR_ADDRESS_IN_TEXT_REGEX = /\bG[A-Z2-7]{55}\b/g;

/** RFC4648 base32 alphabet used by Stellar's StrKey encoding (no padding). */
const STRKEY_BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** StrKey version byte for an ed25519 public key ("G..." address): 6 << 3. */
const STRKEY_VERSION_BYTE_ED25519_PUBLIC_KEY = 0x30;

/**
 * Decodes an RFC4648 base32 string (no padding) into raw bytes, as used by
 * Stellar's StrKey encoding. Returns `null` if the input contains
 * characters outside the StrKey alphabet.
 */
function base32Decode(input: string): Uint8Array | null {
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];

  for (const char of input) {
    const index = STRKEY_BASE32_ALPHABET.indexOf(char);
    if (index === -1) {
      return null;
    }
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >> bits) & 0xff);
    }
  }

  return Uint8Array.from(bytes);
}

/**
 * CRC-16/XMODEM (poly 0x1021, init 0x0000, no reflect, no xorout) — the
 * checksum algorithm StrKey appends (little-endian) after the version byte
 * and payload.
 */
function crc16xmodem(bytes: Uint8Array): number {
  let crc = 0x0000;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) {
      crc =
        (crc & 0x8000) !== 0
          ? ((crc << 1) ^ 0x1021) & 0xffff
          : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

export function normalizeStellarAddress(address: string): string {
  return address.trim();
}

/**
 * Validates a Stellar "G..." address against the full StrKey policy: 56
 * characters from the StrKey base32 alphabet, the ed25519 public key
 * version byte, and a matching CRC-16/XMODEM checksum. A regex match alone
 * only confirms shape — many regex-valid strings are not real StrKeys
 * because their checksum bytes don't match the payload.
 */
export function isValidStellarAddress(address: string): boolean {
  const trimmed = normalizeStellarAddress(address);

  if (trimmed.startsWith('C')) {
    return validateContractAddress(trimmed).valid;
  }

  if (!STELLAR_ADDRESS_REGEX.test(trimmed)) {
    return false;
  }

  const decoded = base32Decode(trimmed);
  // 1 version byte + 32-byte ed25519 payload + 2-byte checksum.
  if (!decoded || decoded.length !== 35) {
    return false;
  }

  if (decoded[0] !== STRKEY_VERSION_BYTE_ED25519_PUBLIC_KEY) {
    return false;
  }

  const versionAndPayload = decoded.subarray(0, 33);
  const expectedChecksum = crc16xmodem(versionAndPayload);
  const actualChecksum = decoded[33] | (decoded[34] << 8);

  return expectedChecksum === actualChecksum;
}

// ---------------------------------------------------------------------------
// Issue #250 — Muxed (M-) address support
// ---------------------------------------------------------------------------

/** StrKey version byte for a muxed account ("M..." address): 12 << 3. */
const STRKEY_VERSION_BYTE_MUXED = 0x60;

/** Matches M-addresses (69 chars: M + 68 base32). */
const MUXED_ADDRESS_REGEX = /^M[A-Z2-7]{68}$/;

/** Matches bare M-addresses embedded in free-form text. */
const MUXED_ADDRESS_IN_TEXT_REGEX = /\bM[A-Z2-7]{68}\b/g;

/**
 * Validates a Stellar muxed ("M...") address against the full StrKey policy:
 * 69 characters (M + 68 base32), version byte 0x60, and a matching CRC-16/XMODEM checksum.
 *
 * M-addresses encode: 1 version byte + 32-byte ed25519 key + 8-byte muxed ID + 2-byte checksum = 43 bytes → 69 base32 chars.
 */
export function isValidMuxedAddress(address: string): boolean {
  const trimmed = normalizeStellarAddress(address);
  if (!MUXED_ADDRESS_REGEX.test(trimmed)) {
    return false;
  }

  const decoded = base32Decode(trimmed);
  // 1 version + 32 key + 8 id + 2 checksum = 43 bytes.
  if (!decoded || decoded.length !== 43) {
    return false;
  }

  if (decoded[0] !== STRKEY_VERSION_BYTE_MUXED) {
    return false;
  }

  const versionAndPayload = decoded.subarray(0, 41);
  const expectedChecksum = crc16xmodem(versionAndPayload);
  const actualChecksum = decoded[41] | (decoded[42] << 8);

  return expectedChecksum === actualChecksum;
}

/**
 * Decodes a Stellar muxed ("M...") address into the underlying G-address and muxed ID.
 *
 * Returns `null` if the input is not a valid M-address.
 */
export function decodeMuxedAddress(
  mAddress: string,
): { gAddress: string; muxedId: bigint } | null {
  const trimmed = normalizeStellarAddress(mAddress);
  if (!isValidMuxedAddress(trimmed)) {
    return null;
  }

  const decoded = base32Decode(trimmed);
  if (!decoded || decoded.length !== 43) {
    return null;
  }

  // Extract 32-byte ed25519 key (bytes 1-32) and encode as G-address
  const ed25519Key = decoded.slice(1, 33);
  const gVersionAndPayload = Uint8Array.from([STRKEY_VERSION_BYTE_ED25519_PUBLIC_KEY, ...ed25519Key]);
  const gChecksum = crc16xmodem(gVersionAndPayload);
  const gBytes = Uint8Array.from([...gVersionAndPayload, gChecksum & 0xff, (gChecksum >> 8) & 0xff]);

  // Encode as base32
  let bits = 0;
  let value = 0;
  let gAddress = '';
  for (const byte of gBytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      gAddress += STRKEY_BASE32_ALPHABET[(value >> bits) & 0x1f];
    }
  }

  // Extract 8-byte muxed ID (bytes 33-40, big-endian per SEP-0023)
  let muxedId = 0n;
  for (let i = 33; i <= 40; i++) {
    muxedId = (muxedId << 8n) | BigInt(decoded[i]);
  }

  return { gAddress, muxedId };
}

/**
 * Converts a Stellar muxed ("M...") address to the underlying G-address.
 * Throws if the input is not a valid M-address.
 */
export function convertMuxedToGAddress(address: string): string {
  const result = decodeMuxedAddress(address);
  if (!result) {
    throw new Error(
      `Invalid Stellar muxed address "${address}". Expected a 69-character M-address with valid StrKey checksum.`,
    );
  }
  return result.gAddress;
}

export interface AddressExtractionResult {
  /** The first valid Stellar address found (G or M), or undefined if none. */
  address: string | undefined;
  /** All valid Stellar addresses found in the text (G and M, deduplicated, order preserved). */
  allAddresses: string[];
}

/**
 * Extract Stellar addresses (G-addresses and M-addresses) from free-form text such as an issue body.
 *
 * Scans the text for all 56-character G-address sequences and 69-character
 * M-address sequences, validates each one, and returns the first valid hit
 * together with a deduplicated list of every valid address found.
 *
 * Safe to call with arbitrary untrusted input — performs no network requests
 * and never throws.
 *
 * @param text - Issue body, comment text, or any free-form string.
 * @returns `address` (first found) and `allAddresses` (all found, deduped).
 */
export function extractStellarAddressFromText(
  text: string | undefined | null,
): AddressExtractionResult {
  if (!text) {
    return { address: undefined, allAddresses: [] };
  }

  STELLAR_ADDRESS_IN_TEXT_REGEX.lastIndex = 0;
  MUXED_ADDRESS_IN_TEXT_REGEX.lastIndex = 0;
  const seen = new Set<string>();
  const allAddresses: string[] = [];

  let match: RegExpExecArray | null;
  while ((match = STELLAR_ADDRESS_IN_TEXT_REGEX.exec(text)) !== null) {
    const candidate = match[0];
    if (isValidStellarAddress(candidate) && !seen.has(candidate)) {
      seen.add(candidate);
      allAddresses.push(candidate);
    }
  }

  // Also scan for M-addresses (Issue #250)
  while ((match = MUXED_ADDRESS_IN_TEXT_REGEX.exec(text)) !== null) {
    const candidate = match[0];
    if (isValidMuxedAddress(candidate) && !seen.has(candidate)) {
      seen.add(candidate);
      allAddresses.push(candidate);
    }
  }

  return {
    address: allAddresses[0],
    allAddresses,
  };
}

export function validateStellarAddress(address: string): void {
  if (!address || !address.trim()) {
    throw new Error("stellar_address_input is required.");
  }

  if (address.trim().startsWith('C')) {
    if (!isValidStellarAddress(address)) {
      throw new Error(
        `Invalid Stellar address "${address}". Expected a valid Soroban contract C-address "C" + 55 base32 chars.`,
      );
    }
    return;
  }

  if (!isValidStellarAddress(address) && !isValidMuxedAddress(address)) {
    throw new Error(
      `Invalid Stellar address "${address}". Expected a 56-character G-address or 69-character M-address ` +
        'with a valid StrKey checksum.',
    );
  }
}

export function parseMinXlmReserve(value: string): string {
  const normalized = value.trim();
  const parsed = Number(normalized);
  if (!normalized || !Number.isFinite(parsed) || parsed < 0) {
    throw new Error(
      `min_xlm_reserve must be a non-negative number. Received: "${value}"`,
    );
  }
  return normalized;
}

export function parseMinAssetBalance(value: string): string | undefined {
  const normalized = value.trim();
  if (!normalized) {
    return undefined;
  }
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(
      `min_asset_balance must be a non-negative number. Received: "${value}"`,
    );
  }
  return normalized;
}

export function parseTrustlineLimit(value: string): number {
  const normalized = value.trim();
  const parsed = Number(normalized);
  if (!normalized || !Number.isFinite(parsed) || parsed < 0) {
    throw new Error(
      `min_trustline_limit must be a non-negative number. Received: "${value}"`,
    );
  }
  return parsed;
}

export function estimateTrustlineSetupCost(): number {
  return STELLAR_MIN_ACCOUNT_BALANCE_XLM + STELLAR_BASE_RESERVE_XLM;
}

export function formatXlmDeficit(required: number, actual: number): string {
  return Math.max(0, required - actual).toFixed(7);
}

export function formatAssetDeficit(required: number, actual: number): string {
  return Math.max(0, required - actual).toFixed(7);
}

/** Stellar amounts have 7 decimal places: 1 unit = 10,000,000 stroops. */
export const STROOPS_PER_UNIT = 10_000_000n;

/**
 * Convert a non-negative decimal amount (Horizon balance string or
 * `min_asset_balance` value) to integer stroops without floating-point math.
 *
 * Digits beyond the 7th decimal are dropped (`'floor'`) or rounded up to the
 * next stroop (`'ceil'`). Because balances are whole stroops,
 * `balance >= threshold` is equivalent to `balance >= ceil(threshold)`.
 * Unparseable values yield `0n`, matching `parseHorizonBalance`.
 */
export function toStroops(value: string | number, rounding: 'floor' | 'ceil' = 'floor'): bigint {
  let text = String(value).trim();
  if (/e/i.test(text)) {
    // Exponent notation (e.g. `1e-8`) — expand to a plain decimal string.
    const parsed = Number(text);
    text = Number.isFinite(parsed) ? parsed.toFixed(20) : '';
  }
  const match = /^(\d*)(?:\.(\d*))?$/.exec(text);
  if (!match || (match[1] === '' && !match[2])) return 0n;

  const fraction = match[2] ?? '';
  let stroops = BigInt(match[1] || '0') * STROOPS_PER_UNIT + BigInt(fraction.slice(0, 7).padEnd(7, '0'));
  if (rounding === 'ceil' && /[1-9]/.test(fraction.slice(7))) stroops += 1n;
  return stroops;
}

/** Format integer stroops as a 7-decimal amount string, e.g. `15000000n` → `'1.5000000'`. */
export function formatStroops(stroops: bigint): string {
  const whole = stroops / STROOPS_PER_UNIT;
  const fraction = (stroops % STROOPS_PER_UNIT).toString().padStart(7, '0');
  return `${whole}.${fraction}`;
}

/**
 * Renders the sponsor-aware reserve math behind a `ReserveRequirement` as a
 * short human-readable clause, e.g.
 * "protocol minimum **1.5 XLM** = (2 + 1 subentry) × 0.5 XLM, floor **1.5 XLM**".
 */
function explainReserveRequirement(reserve: ReserveRequirement): string {
  const sponsorClause =
    reserve.numSponsoring !== 0 || reserve.numSponsored !== 0
      ? ` + ${reserve.numSponsoring} sponsoring − ${reserve.numSponsored} sponsored`
      : '';
  const subentryWord = reserve.subentryCount === 1 ? 'subentry' : 'subentries';
  const formula = `(2 + ${reserve.subentryCount} ${subentryWord}${sponsorClause}) × ${STELLAR_BASE_RESERVE_XLM} XLM`;
  return `protocol minimum **${reserve.protocolMinimum} XLM** = ${formula}, floor **${reserve.configuredFloor} XLM**`;
}

// ---------------------------------------------------------------------------
// Issue #981 — skip-when-label gate
// ---------------------------------------------------------------------------

/**
 * Parse `config.skipWhenLabel` into a normalized, deduplicated list of label
 * names. Returns an empty array when unset.
 */
export function parseSkipWhenLabels(config: Pick<CheckConfig, 'skipWhenLabel'>): string[] {
  const raw = config.skipWhenLabel;
  if (!raw) return [];
  const list = Array.isArray(raw)
    ? raw
    : raw.split(',');
  return [...new Set(list.map((l) => l.trim()).filter(Boolean))];
}

/**
 * Result of a skip-when-label evaluation (Issue #981).
 *
 * When `skipped` is true the caller should skip all Horizon checks and return
 * a {@link ValidationResult} with every check row set to 'Skipped', together
 * with the `summaryLine` surfaced in the sticky comment so a Wave operator
 * can tell at a glance why the run did not validate.
 */
export interface SkipWhenLabelResult {
  /** True when at least one configured skip label is present in `activeLabels`. */
  skipped: boolean;
  /**
   * The first label that matched, when `skipped` is true.
   * `undefined` when `skipped` is false.
   */
  matchedLabel?: string;
  /**
   * All configured skip labels that were found in `activeLabels`.
   * Empty when `skipped` is false.
   */
  matchedLabels: string[];
  /**
   * Audit-friendly one-line summary (safe for Markdown and log output).
   * Present when `skipped` is true; empty string when false.
   *
   * Example:
   * "⏭️ Validation skipped — label `wave:skip` is present (skip_when_label)."
   */
  summaryLine: string;
}

/**
 * Evaluate whether any configured skip-when-label is active.
 *
 * @param config       The `CheckConfig` carrying `skipWhenLabel`.
 * @param activeLabels Labels currently on the issue/PR (plain strings, not
 *                     GitHub API objects).
 * @returns            A {@link SkipWhenLabelResult} describing whether and
 *                     why the run should be skipped.
 */
export function evaluateSkipWhenLabel(
  config: Pick<CheckConfig, 'skipWhenLabel'>,
  activeLabels: readonly string[],
): SkipWhenLabelResult {
  const skipLabels = parseSkipWhenLabels(config);
  if (skipLabels.length === 0 || activeLabels.length === 0) {
    return { skipped: false, matchedLabels: [], summaryLine: '' };
  }

  const activeLower = activeLabels.map((l) => l.trim().toLowerCase());
  const matched = skipLabels.filter((sl) => activeLower.includes(sl.toLowerCase()));

  if (matched.length === 0) {
    return { skipped: false, matchedLabels: [], summaryLine: '' };
  }

  const displayLabel = matched[0];
  const extraCount = matched.length - 1;
  const extraClause = extraCount > 0 ? ` (and ${extraCount} more)` : '';
  const summaryLine =
    `⏭️ Validation skipped — label \`${displayLabel}\`${extraClause} is present (skip_when_label).`;

  return {
    skipped: true,
    matchedLabel: displayLabel,
    matchedLabels: matched,
    summaryLine,
  };
}

/**
 * Build a ValidationResult that marks every check as 'Skipped' because a
 * skip-when-label matched (Issue #981).
 *
 * The result is `valid: false` with every check row set to `'Skipped'` so
 * downstream consumers (badge, SARIF, comment) can distinguish it from a
 * genuine failure. The `reasonCode` is set to `LABEL_SKIP` for metrics.
 *
 * The `summaryLine` from {@link evaluateSkipWhenLabel} is attached to the
 * first check's `detail` so the sticky comment shows an audit-friendly
 * explanation without cluttering the other rows.
 */
export function skipWhenLabelResult(skipResult: SkipWhenLabelResult): ValidationResult {
  const detail = skipResult.summaryLine || 'Skipped';
  return {
    valid: false,
    accountFunded: false,
    trustlineExists: false,
    xlmBalance: '0',
    xlmReserveMet: false,
    reasonCode: 'LABEL_SKIP',
    checks: [
      { passed: false, label: 'Account funded', detail: 'Skipped' },
      { passed: false, label: 'USDC trustline', detail: 'Skipped' },
      { passed: false, label: 'XLM reserve', detail: 'Skipped' },
    ],
    remediation: detail,
  };
}

export function runAccountChecks(
  account: HorizonAccount,
  config: CheckConfig,
  /**
   * Asset issuer account used for the SEP-0001 home domain check (Issue
   * #708). `null` means the issuer could not be fetched. When omitted, the
   * checked account itself is inspected (legacy behaviour).
   */
  issuerAccount?: HorizonAccount | null,
): ValidationResult {
  const xlmBalance = getNativeBalance(account);
  const xlmNumeric = parseHorizonBalance(xlmBalance);
  const trustlineBalance = findTrustlineBalance(
    account,
    config.assetCode,
    config.assetIssuer,
  );
  const trustlineExistsRaw = trustlineBalance !== undefined;
  const trustlineAuthorized = trustlineBalance
    ? isTrustlineAuthorized(trustlineBalance)
    : undefined;
  const { clawbackEnabled } = getAssetClawbackStatus(trustlineBalance);

  // Issue #730 — Soroban SAC issuers are contract ids (C-addresses). A Horizon
  // account's `balances` array only ever names G-account issuers, so a SAC
  // balance can neither be confirmed nor denied through the classic trustline
  // path. Detect the flavour up front so the comment says which world we are in
  // instead of reporting a misleading "no trustline" for a contract issuer.
  const assetIssuerKind = classifyAssetIssuer(config.assetIssuer);
  const sacIssuer = isSorobanContractIssuer(config.assetIssuer);

  const unauthorizedPolicy = config.unauthorizedTrustlinePolicy ?? "warn";
  // Horizon only reports `is_authorized: false` for a trustline that is
  // currently unauthorized. Keep this independent from clawback and from the
  // issuer's immutable/revocable flags: those flags describe future state,
  // while this policy evaluates the account's present authorization state.
  const isUnauthorized = trustlineExistsRaw && trustlineAuthorized === false;

  // Detect issuer flags for enhanced messaging (Issue #248)
  const issuerAuthRevocable = account.flags?.auth_revocable ?? false;

  const clawbackStrictMode = config.clawbackStrictMode ?? false;

  // Issue #898: the authorization/clawback precedence lives in one decision
  // table (`ISSUER_AUTH_FLAG_DECISION_TABLE` in src/assets.ts) so per-asset
  // webhook codes, docs and this check cannot drift apart.
  const authFlagVerdict = resolveIssuerAuthFlagVerdict({
    trustlineExists: trustlineExistsRaw,
    trustlineAuthorized,
    clawbackEnabled,
    authRequired: account.flags?.auth_required,
    authRevocable: account.flags?.auth_revocable,
    authImmutable: account.flags?.auth_immutable,
    unauthorizedTrustlinePolicy: unauthorizedPolicy,
    clawbackStrictMode,
  });
  const authorizationBlocks = authFlagVerdict.authorizationBlocks;
  const clawbackBlocks = authFlagVerdict.clawbackBlocks;

  const trustlineExists = trustlineExistsRaw && !authorizationBlocks;

  const reserveRequirement = buildReserveRequirement(
    config.minXlmReserve,
    xlmNumeric,
    account,
  );
  const xlmReserveMet = reserveRequirement.met;
  const hasAnyTrustlines = account.balances.some((b) => isCreditBalance(b));
  // Issue #249: LP shares (liquidity_pool_shares) are explicitly excluded via
  // isCreditBalance() — only credit_alphanum4/credit_alphanum12 count as trustlines.
  // LP shares must never be treated as asset trustlines for readiness checks.

  const assetBalanceRaw = getAssetBalance(
    account,
    config.assetCode,
    config.assetIssuer,
  );
  const minAssetBalanceRequired = Number(config.minAssetBalance ?? 0);
  // Issue #476: compare in integer stroops so large balances and thresholds
  // with more than 7 decimals never round across the boundary.
  const assetBalanceRequirement = buildAssetBalanceRequirement(
    toStroops(config.minAssetBalance ?? 0, 'ceil'),
    toStroops(assetBalanceRaw),
  );
  const assetBalanceCheckEnabled = assetBalanceRequirement.required > 0n;
  const assetBalanceMet = !assetBalanceCheckEnabled || assetBalanceRequirement.met;

  const safeAssetCode = escapeMarkdownInline(normalizeAssetCode(config.assetCode));
  const reserveExplanation = explainReserveRequirement(reserveRequirement);

  const trustlineLimit = getTrustlineLimit(
    account,
    config.assetCode,
    config.assetIssuer,
  );
  const trustlineLimitNumeric = parseHorizonBalance(trustlineLimit);
  const trustlineLimitMet =
    !config.minTrustlineLimit ||
    trustlineLimitNumeric >= config.minTrustlineLimit;

  let trustlineDetail: string;
  if (trustlineExistsRaw && isUnauthorized) {
    trustlineDetail = authorizationBlocks
      ? `Trustline for **${safeAssetCode}** exists but is **not authorized** by the issuer (${inlineCode(config.assetIssuer)}) — blocked by \`unauthorized_trustline_policy: fail\`.`
      : `Trustline for **${safeAssetCode}** (${inlineCode(config.assetIssuer)}) is configured, but **not yet authorized** by the issuer — transfers will fail until authorized.`;
    // Issue #248: Add auth_revocable context when relevant
    if (issuerAuthRevocable) {
      trustlineDetail +=
        ' The issuer has **AUTH_REVOCABLE** enabled, meaning authorized trustlines can be **revoked** at any time.';
    }
  } else if (trustlineExistsRaw) {
    trustlineDetail = `Trustline for **${safeAssetCode}** (${inlineCode(config.assetIssuer)}) is configured.`;
    // Issue #248: Add clawback context when relevant (non-strict mode)
    if (clawbackEnabled && !clawbackStrictMode) {
      trustlineDetail += ' **Clawback is enabled** — the issuer can reclaim assets at any time.';
    }
  } else if (hasAnyTrustlines) {
    trustlineDetail = `Account has trustlines, but not for **${safeAssetCode}** issued by ${inlineCode(config.assetIssuer)}.`;
  } else {
    trustlineDetail = 'Account has **zero trustlines** — add a trustline before receiving this asset.';
  }

  // Issue #730 — replace the classic wording with contract-aware wording when
  // the issuer is a Soroban SAC contract. The verdict itself is unchanged
  // (a SAC balance is still not observable over classic Horizon), but the
  // operator is told *why* and how to verify it, instead of being sent to add
  // a trustline that cannot exist for a contract issuer.
  if (sacIssuer && !trustlineExistsRaw) {
    trustlineDetail = `**${safeAssetCode}** is issued by the Soroban SAC contract ${inlineCode(config.assetIssuer)}. SAC balances are **not** exposed as classic Horizon trustlines, so this check cannot confirm the balance — verify it on the Stellar Lab contract page or the Soroban RPC (\`getContractData\`) instead of adding a classic trustline.`;
  }

  const checks: CheckResultItem[] = [
    {
      passed: true,
      label: "Account funded",
      detail: `Account ${inlineCode(account.account_id)} is active on the Stellar network.`,
    },
    {
      passed: trustlineExists,
      label: `${safeAssetCode} trustline`,
      detail: trustlineDetail,
    },
    {
      passed: xlmReserveMet,
      label: "XLM reserve",
      detail: xlmReserveMet
        ? `Balance **${inlineCode(xlmBalance)} XLM** meets the required **${reserveRequirement.required} XLM** — ${reserveExplanation}.`
        : `Balance **${inlineCode(xlmBalance)} XLM** is below the required **${reserveRequirement.required} XLM** — ${reserveExplanation}.`,
    },
  ];

  if (config.minTrustlineLimit !== undefined) {
    checks.push({
      passed: trustlineExists && trustlineLimitMet,
      label: "Trustline limit",
      detail: trustlineExists
        ? trustlineLimitMet
          ? `Trustline limit is **${inlineCode(trustlineLimit)} ${safeAssetCode}** (minimum required: **${config.minTrustlineLimit} ${safeAssetCode}**).`
          : `Trustline limit is **${inlineCode(trustlineLimit)} ${safeAssetCode}** but **${config.minTrustlineLimit} ${safeAssetCode}** is required.`
        : `Cannot verify trustline limit (${safeAssetCode} trustline does not exist).`,
    });
  }

  if (assetBalanceCheckEnabled) {
    const assetBalanceCheckDetail = trustlineExists
      ? assetBalanceMet
        ? `Balance **${inlineCode(assetBalanceRaw)} ${safeAssetCode}** meets the minimum of **${minAssetBalanceRequired} ${safeAssetCode}**.`
        : `Balance **${inlineCode(assetBalanceRaw)} ${safeAssetCode}** is below the required **${minAssetBalanceRequired} ${safeAssetCode}**. Deficit: **${assetBalanceRequirement.missing} ${safeAssetCode}**.`
      : `Cannot verify ${safeAssetCode} balance — trustline is not configured yet.`;

    checks.push({
      passed: assetBalanceMet || !trustlineExists,
      label: `${safeAssetCode} minimum balance`,
      detail: assetBalanceCheckDetail,
    });
  }

  if (trustlineExistsRaw && clawbackEnabled && clawbackStrictMode) {
    checks.push({
      passed: false,
      label: `${safeAssetCode} clawback safety`,
      detail: `**${safeAssetCode}** has **clawback enabled** for this trustline (${inlineCode(config.assetIssuer)}) — blocked by \`clawback_strict_mode: true\`.`,
    });
  }

  let homeDomainCheck: HomeDomainCheckResult | undefined;
  if (config.homeDomainCheckEnabled) {
    homeDomainCheck = evaluateHomeDomain(
      issuerAccount === undefined ? account : issuerAccount,
      config,
    );
  }
  // The home domain row only gates `valid` when it is actually emitted below.
  const homeDomainBlocks =
    Boolean(config.homeDomainCheckEnabled) &&
    !config.stellarTomlFetchEnabled &&
    homeDomainCheck?.blocksValid === true;

  const buildResult = (): ValidationResult => {
    // The on-chain home_domain check always runs when enabled; the optional
    // stellar.toml fetch (stellar_toml_fetch_enabled) is layered on top by
    // the caller and never replaces it (Issue #709).
    if (config.homeDomainCheckEnabled && homeDomainCheck) {
      globalMetrics.incrementCounter(`home_domain_${homeDomainCheck.outcome}`);
      globalMetrics.recordMetric("home_domain_check", 1, "count", {
        outcome: homeDomainCheck.outcome,
        mode: config.homeDomainCheckMode ?? "warn",
      });

      const homeDomainPassed =
        !homeDomainCheck.blocksValid || homeDomainCheck.outcome === "valid";
      // Issue #708: in warn mode a missing/mismatched domain keeps the row
      // passing, so flag it visibly instead of rendering a plain success.
      const homeDomainWarnOnly = homeDomainPassed && homeDomainCheck.outcome !== "valid";
      checks.push({
        passed: homeDomainPassed,
        label: "SEP-0001 home domain",
        detail: homeDomainWarnOnly
          ? `⚠️ ${homeDomainCheck.detail} Warning only (\`home_domain_check_mode: warn\`).`
          : homeDomainCheck.detail,
      });
    }
    const valid = checks.every((c) => c.passed);
    let remediation: string | undefined;

    if (!valid) {
      const network = inferStellarNetwork(config.horizonUrl ?? "");
      const steps: string[] = [];
      if (authorizationBlocks) {
        steps.push(
          `Ask the asset issuer (${inlineCode(config.assetIssuer)}) to authorize this trustline for ${inlineCode(account.account_id)}. The issuer has AUTHORIZATION_REQUIRED enabled, so a Change Trust operation alone is not enough — the issuer must submit a SetTrustLineFlags (or legacy AllowTrust) operation.`,
        );
      } else if (!trustlineExists) {
        steps.push(
          `Add a **${safeAssetCode}** trustline using [Stellar Laboratory](${buildChangeTrustLink(network)}) (Change Trust operation) or a wallet such as [LOBSTR](${buildLobstrLink()}).`,
        );
      }
      if (!xlmReserveMet) {
        steps.push(
          `Send at least **${reserveRequirement.missing} XLM** to ${inlineCode(account.account_id)} to meet the reserve requirement.`,
        );
      }
      if (trustlineExists && !trustlineLimitMet && config.minTrustlineLimit) {
        steps.push(
          `Increase the ${safeAssetCode} trustline limit to at least **${config.minTrustlineLimit} ${safeAssetCode}** using [Stellar Laboratory](${buildChangeTrustLink(network)}) (Manage Trust operation) or a wallet. Current limit is **${inlineCode(trustlineLimit)} ${safeAssetCode}**.`,
        );
      }
      if (assetBalanceCheckEnabled && !assetBalanceMet && trustlineExists) {
        steps.push(
          `Acquire at least **${assetBalanceRequirement.missing} ${safeAssetCode}** to meet the minimum asset balance requirement of **${minAssetBalanceRequired} ${safeAssetCode}**.`,
        );
      }
      if (clawbackBlocks) {
        steps.push(
          `This asset has clawback enabled, which is blocked by \`clawback_strict_mode: true\`. Choose a different asset, or set \`clawback_strict_mode: false\` to proceed with a warning instead.`,
        );
      }
      if (homeDomainBlocks && homeDomainCheck) {
        steps.push(homeDomainRemediation(homeDomainCheck, config));
      }
      remediation = steps.join("\n\n");
    }

    const sponsorshipInfo: SponsorshipInfo = {
      numSponsoring: account.num_sponsoring ?? 0,
      numSponsored: account.num_sponsored ?? 0,
    };

    const claimableBalancePolicy = config.claimableBalancePolicy ?? "ignore";
    const claimableBalanceCount = config.claimableBalanceCount ?? 0;
    const hasClaimables = claimableBalanceCount > 0;
    if (claimableBalancePolicy === "count" && hasClaimables) {
      checks.push({
        passed: true,
        label: "Claimable balances",
        detail: `Account has **${claimableBalanceCount} claimable balance(s)** — these are not counted toward \`account_funded\` but can be claimed via Horizon claimable_balances endpoint.`,
      });
      globalMetrics.incrementCounter("claimable_balances_found");
      globalMetrics.recordMetric(
        "claimable_balances_count",
        claimableBalanceCount,
        "count",
        {
          policy: "count",
        },
      );
    }

    return {
      valid,
      accountFunded: true,
      trustlineExists,
      trustlineAuthorized,
      clawbackEnabled: trustlineExistsRaw ? clawbackEnabled : undefined,
      unauthorizedTrustlinePolicy: unauthorizedPolicy,
      assetIssuerKind,
      xlmBalance,
      xlmReserveMet,
      assetBalance: assetBalanceRaw,
      assetBalanceMet,
      trustlineLimit,
      checks,
      remediation,
      claimableBalanceCount,
      hasClaimableBalances: hasClaimables,
      // Issue #666: an unauthorized trustline blocked by
      // `unauthorized_trustline_policy: fail` must surface the documented
      // TRUSTLINE_UNAUTHORIZED code instead of the generic TRUSTLINE_MISSING
      // that `authorizationBlocks` would otherwise fall through to.
      // Issue #665: `clawback_strict_mode: true` blocking a clawback-enabled
      // trustline must surface CLAWBACK_BLOCKED, also documented in USAGE.md.
      // Both codes are part of the public catalog (schemas/reason-codes.json),
      // so downstream payout gates can switch on them directly.
      reasonCode: (() => {
        if (valid) return "SUCCESS";
        // Issue #729: an unauthorized trustline blocked by
        // `unauthorized_trustline_policy: fail` is a *policy* failure, not a
        // missing trustline — the trustline exists on-chain. Reporting
        // TRUSTLINE_MISSING here sent triage to the wrong remediation step
        // ("add a trustline") when the real fix is an issuer SetTrustLineFlags.
        // Combined auth_required/auth_immutable/clawback states still use
        // authorization precedence: the actionable fix is issuer approval,
        // not adding a second trustline or changing clawback policy.
        if (authorizationBlocks) return "TRUSTLINE_UNAUTHORIZED";
        // Issue #730: a Soroban SAC issuer never appears in a Horizon account's
        // `balances` array, so "trustline missing" would be a false accusation
        // against a contract issuer. Report the contract-specific code instead.
        if (sacIssuer && !trustlineExists) return "SAC_ISSUER_NOT_VERIFIABLE";
        // Issue #665: `clawback_strict_mode: true` blocking a clawback-enabled
        // trustline is a policy block on an existing trustline — surface the
        // documented CLAWBACK_BLOCKED code instead of the generic FAILED.
        if (clawbackBlocks) return "CLAWBACK_BLOCKED";
        if (!trustlineExists) return "TRUSTLINE_MISSING";
        if (!xlmReserveMet) return "RESERVE_TOO_LOW";
        if (config.minTrustlineLimit && !trustlineLimitMet)
          return "TRUSTLINE_LIMIT_TOO_LOW";
        // Issue #708: a strict-mode home domain failure gets its own code so
        // payout gates and SARIF consumers can tell it apart from FAILED.
        if (homeDomainBlocks && homeDomainCheck?.outcome === "mismatch")
          return "HOME_DOMAIN_MISMATCH";
        if (homeDomainBlocks) return "HOME_DOMAIN_MISSING";
        return "FAILED";
      })(),
      failedCheckLabels: toFailedCheckCodes(checks),
      reserveRequirement,
      homeDomainCheck,
      sponsorshipInfo,
    };
  };

  return buildResult();

}
export function unfundedAccountResult(
  stellarAddress: string,
  config: CheckConfig,
  mismatchHint?: NetworkMismatchHint,
  claimableCount?: number,
): ValidationResult {
  const safeAssetCode = escapeMarkdownInline(normalizeAssetCode(config.assetCode));
  const safeAddress = inlineCode(stellarAddress);
  const network = inferStellarNetwork(config.horizonUrl ?? "");
  const assetBalanceCheckEnabled = Number(config.minAssetBalance ?? 0) > 0;

  // Build the "not found" detail, extended with mismatch context when available
  // Uses centralized deterministic builder so public↔testnet produce identical format.
  let notFoundDetail = `Account ${safeAddress} was **not found** on Horizon — it may not be funded or activated yet.`;
  if (mismatchHint) {
    notFoundDetail = buildNetworkMismatchDetail(stellarAddress, mismatchHint);
  }
  // Claimable-balance-aware funded definition (Issue #260): when policy is 'count' and
  // claimableCount >0, surface an informational note. This does NOT set accountFunded true;
  // the account is still unfunded, but the contributor is told claimables exist.
  const claimablePolicy = config.claimableBalancePolicy ?? 'ignore';
  const hasClaimables = typeof claimableCount === 'number' && claimableCount > 0;
  if (claimablePolicy === 'count' && hasClaimables) {
    notFoundDetail += ` It has **${claimableCount} claimable balance(s)** on Horizon — these must be claimed after funding.`;
  } else if (claimablePolicy === 'ignore' && hasClaimables) {
    // When ignoring, we do not mention claimables in the funded check to keep today's behavior.
    // Metrics still tracked for observability if caller fetched count.
  }

  const checks: CheckResultItem[] = [
    {
      passed: false,
      label: "Account funded",
      detail: notFoundDetail,
    },
    {
      passed: false,
      label: `${safeAssetCode} trustline`,
      detail: "Cannot verify trustline until the account exists.",
    },
    {
      passed: false,
      label: "XLM reserve",
      detail: `Cannot verify XLM balance. Fund the account with at least **${config.minXlmReserve} XLM**.`,
    },
  ];

  if (assetBalanceCheckEnabled) {
    checks.push({
      passed: false,
      label: `${safeAssetCode} minimum balance`,
      detail: `Cannot verify ${safeAssetCode} balance — Fund the account and establish a trustline first.`,
    });
  }

  // Claimable balances informational check (Issue #260) — only when policy is count
  const claimablePolicyForCheck = config.claimableBalancePolicy ?? 'ignore';
  if (claimablePolicyForCheck === 'count' && typeof claimableCount === 'number' && claimableCount > 0) {
    checks.push({
      passed: true,
      label: "Claimable balances",
      detail: `Account has **${claimableCount} claimable balance(s)** pending claim. Fund the account first, then claim via Horizon or wallet.`,
    });
  }

  // Base remediation steps
  const remediationSteps = [
    `Activate ${safeAddress} by sending at least **${STELLAR_MIN_ACCOUNT_BALANCE_XLM} XLM** (Stellar minimum account balance).`,
    `Then add a **${safeAssetCode}** trustline via [Stellar Laboratory](${buildChangeTrustLink(network)}) or [LOBSTR](${buildLobstrLink()}).`,
    `Estimated setup cost: ~**${estimateTrustlineSetupCost()} XLM** (1 XLM base + 0.5 XLM per trustline reserve).`,
  ];

  // Claimable remediation when policy is count
  if (
    (config.claimableBalancePolicy ?? "ignore") === "count" &&
    typeof claimableCount === "number" &&
    claimableCount > 0
  ) {
    remediationSteps.push(
      `This address has **${claimableCount} claimable balance(s)** awaiting claim. After funding, claim them via [Horizon claimable_balances endpoint](${config.horizonUrl ?? "https://horizon.stellar.org"}/claimable_balances?claimant=${stellarAddress}) or a wallet that supports claimable balances.`,
    );
  }

  // Prepend network-mismatch guidance when detected so it's the first thing a
  // contributor reads.
  if (mismatchHint) {
    const strings = getStrings('en');
    const correctUrl = canonicalHorizonUrl(mismatchHint.configuredNetwork);
    const altUrl = canonicalHorizonUrl(mismatchHint.activeOnNetwork);
    remediationSteps.unshift(
      `${strings.networkMismatchDetected} ${strings.networkMismatchConfiguredNetwork}` +
        ` **${mismatchHint.configuredNetwork}** (${correctUrl}) and ${strings.networkMismatchActiveNetwork}` +
        ` **${mismatchHint.activeOnNetwork}** (${altUrl}).`,
      `${strings.networkMismatchFix} ${strings.networkMismatchUpdateUrl}`,
    );
  }

  // SEP-0001 home domain: account is unfunded so issuer data is unavailable.
  let homeDomainCheck: HomeDomainCheckResult | undefined;
  if (config.homeDomainCheckEnabled) {
    homeDomainCheck = evaluateHomeDomain(null, config);
    globalMetrics.incrementCounter(`home_domain_${homeDomainCheck.outcome}`);
    globalMetrics.recordMetric("home_domain_check", 1, "count", {
      outcome: homeDomainCheck.outcome,
      mode: config.homeDomainCheckMode ?? "warn",
    });
    checks.push({
      // Unfunded path: home domain cannot be verified, treat as non-blocking regardless of mode
      passed: true,
      label: 'SEP-0001 home domain',
      detail: 'Cannot verify issuer home domain — account is not yet funded.',
    });
  }

  return {
    valid: false,
    reasonCode: "ACCOUNT_NOT_FUNDED",
    accountFunded: false,
    trustlineExists: false,
    xlmBalance: "0",
    xlmReserveMet: false,
    assetBalance: "0",
    assetBalanceMet: false,
    checks,
    remediation: remediationSteps.join("\n\n"),
    failedCheckLabels: toFailedCheckCodes(checks),
    sponsorshipInfo: { numSponsoring: 0, numSponsored: 0 },
    homeDomainCheck,
    claimableBalanceCount:
      typeof claimableCount === "number" ? claimableCount : 0,
    hasClaimableBalances:
      typeof claimableCount === "number" && claimableCount > 0,
  };
}

export function getFailedCheckLabels(result: ValidationResult): string[] {
  return result.checks
    .filter((check) => !check.passed)
    .map((check) => check.label);
}

/**
 * Map human-readable check labels to stable snake_case codes used by
 * gating / metrics / fail_on_missing benchmarks.
 */
function toFailedCheckCodes(checks: CheckResultItem[]): string[] {
  const codes: string[] = [];
  for (const check of checks) {
    if (check.passed) continue;
    const label = check.label.toLowerCase();
    if (label.includes("horizon")) {
      codes.push("horizon_available");
    } else if (label.includes("account funded")) {
      codes.push("account_funded");
    } else if (
      label.includes("trustline") &&
      !label.includes("limit") &&
      !label.includes("clawback")
    ) {
      codes.push("trustline");
    } else if (label.includes("xlm reserve")) {
      codes.push("xlm_reserve");
    } else if (label.includes("minimum balance")) {
      codes.push("asset_balance");
    } else if (label.includes("trustline limit")) {
      codes.push("trustline_limit");
    } else if (label.includes("home domain")) {
      codes.push("home_domain");
    } else {
      codes.push(label.replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, ""));
    }
  }
  return codes;
}

/**
 * Reduces an error message to something safe to post in a public GitHub
 * comment: only the first line (never a multi-line stack trace) and capped
 * to a sane length. The underlying Error's full `.stack` is never passed
 * into this pipeline in the first place — callers only ever pass
 * `error.message` — but this is a defense-in-depth guard against a
 * message that itself happens to be multi-line or unexpectedly long.
 */
function sanitizeErrorMessageForComment(message: string): string {
  const firstLine = message.split(/\r?\n/)[0] ?? "";
  const MAX_LENGTH = 500;
  return firstLine.length > MAX_LENGTH ? `${firstLine.slice(0, MAX_LENGTH)}…` : firstLine;
}

export function horizonFailureResult(
  message: string,
  config: CheckConfig,
): ValidationResult {
  // `message` may originate from the configured Horizon endpoint's HTTP
  // response body (e.g. the `detail`/`title` fields of an error payload),
  // which is not trusted content — sanitize and escape it before it lands
  // in the Markdown comment so it can't dump a stack trace, inject
  // formatting/links, or break out of the comment structure.
  const safeMessage = escapeMarkdownInline(
    sanitizeErrorMessageForComment(message),
  );
  const safeAssetCode = escapeMarkdownInline(normalizeAssetCode(config.assetCode));
  const waitBudgetExhausted = /retry wait budget exhausted|total wait .* cap/i.test(message);
  const failureDetail = waitBudgetExhausted
    ? `Horizon retry wait budget exhausted: ${safeMessage}`
    : safeMessage;
  const failureRemediation = waitBudgetExhausted
    ? "Horizon retry wait budget exhausted before a successful response. Retry the workflow later or increase the configured retry wait budget."
    : "Horizon could not be reached. Retry later or verify your `horizon_url` input and network connectivity.";
  const assetBalanceCheckEnabled = Number(config.minAssetBalance ?? 0) > 0;

  const checks: CheckResultItem[] = [
    {
      passed: false,
      label: "Horizon availability",
      detail: failureDetail,
    },
    {
      passed: false,
      label: `${safeAssetCode} trustline`,
      detail: waitBudgetExhausted
        ? "Check could not be completed because the Horizon retry wait budget was exhausted."
        : "Check could not be completed.",
    },
    {
      passed: false,
      label: "XLM reserve",
      detail: waitBudgetExhausted
        ? "Check could not be completed because the Horizon retry wait budget was exhausted."
        : "Check could not be completed.",
    },
  ];

  if (assetBalanceCheckEnabled) {
    checks.push({
      passed: false,
      label: `${safeAssetCode} minimum balance`,
      detail: waitBudgetExhausted
        ? "Check could not be completed because the Horizon retry wait budget was exhausted."
        : "Check could not be completed.",
    });
  }

  if (config.homeDomainCheckEnabled) {
    globalMetrics.incrementCounter("home_domain_skipped");
    globalMetrics.recordMetric("home_domain_check", 1, "count", {
      outcome: "skipped",
      mode: config.homeDomainCheckMode ?? "warn",
    });
    checks.push({
      passed: true,
      label: 'SEP-0001 home domain',
      detail: 'Cannot verify issuer home domain — Horizon was unreachable.',
    });
  }

  return {
    valid: false,
    reasonCode: waitBudgetExhausted
      ? "HORIZON_WAIT_BUDGET_EXHAUSTED"
      : message.toLowerCase().includes("timed out") || message.toLowerCase().includes("timeout")
        ? "HORIZON_TIMEOUT"
        : "HORIZON_ERROR",
    accountFunded: false,
    trustlineExists: false,
    xlmBalance: "unknown",
    xlmReserveMet: false,
    assetBalance: "unknown",
    assetBalanceMet: false,
    checks,
    remediation: failureRemediation,
    failedCheckLabels: toFailedCheckCodes(checks),
    sponsorshipInfo: { numSponsoring: 0, numSponsored: 0 },
    homeDomainCheck: config.homeDomainCheckEnabled
      ? { outcome: 'skipped', detail: 'Cannot verify — Horizon unreachable.', blocksValid: false }
      : undefined,
  };
}

/**
 * Builds a result for a circuit-breaker fast-fail (Issue #209 / #434).
 *
 * Kept distinct from `horizonFailureResult` because the semantics differ in
 * an important way: when the circuit is open the request **never left the
 * process**, so nothing whatsoever is known about the account. A
 * `HORIZON_ERROR` result implies Horizon answered and the answer was bad.
 * Reporting a tripped circuit as a Horizon error sends triagers hunting for
 * an account problem (or a broken endpoint) that may not exist.
 *
 * PII-safe by construction: the comment, metrics, and debug fields carry only
 * the boolean fact that the breaker tripped — no address, balance, issuer, or
 * endpoint URL is added to the comment by this path.
 */
export function circuitOpenFailureResult(
  message: string,
  config: CheckConfig,
): ValidationResult {
  const safeMessage = escapeMarkdownInline(
    sanitizeErrorMessageForComment(message),
  );
  const safeAssetCode = escapeMarkdownInline(normalizeAssetCode(config.assetCode));
  const assetBalanceCheckEnabled = Number(config.minAssetBalance ?? 0) > 0;

  const skipped = 'Check skipped — the Horizon circuit breaker was open (no request was sent).';
  const checks: CheckResultItem[] = [
    {
      passed: false,
      label: "Horizon availability",
      // The breaker message is generated locally from configured thresholds and
      // contains no account data, so it is safe to surface verbatim.
      detail: safeMessage || skipped,
    },
    {
      passed: false,
      label: `${safeAssetCode} trustline`,
      detail: skipped,
    },
    {
      passed: false,
      label: "XLM reserve",
      detail: skipped,
    },
  ];

  if (assetBalanceCheckEnabled) {
    checks.push({
      passed: false,
      label: `${safeAssetCode} minimum balance`,
      detail: skipped,
    });
  }

  if (config.homeDomainCheckEnabled) {
    globalMetrics.incrementCounter("home_domain_skipped");
    globalMetrics.recordMetric("home_domain_check", 1, "count", {
      outcome: "skipped",
      mode: config.homeDomainCheckMode ?? "warn",
    });
    checks.push({
      passed: true,
      label: "SEP-0001 home domain",
      detail:
        "Cannot verify issuer home domain — the Horizon circuit breaker was open.",
    });
  }

  return {
    valid: false,
    reasonCode: "CIRCUIT_OPEN",
    accountFunded: false,
    trustlineExists: false,
    xlmBalance: "unknown",
    xlmReserveMet: false,
    assetBalance: "unknown",
    assetBalanceMet: false,
    circuitOpen: true,
    checks,
    remediation:
      "The Horizon circuit breaker is open after repeated Horizon failures, so this run " +
      "was short-circuited without contacting Horizon. This is a resilience safeguard, not a " +
      "problem with the account. Wait for the recovery window to elapse and re-run the " +
      "workflow; if it keeps happening, check the health of the configured Horizon endpoint.",
    failedCheckLabels: toFailedCheckCodes(checks),
    sponsorshipInfo: { numSponsoring: 0, numSponsored: 0 },
    homeDomainCheck: config.homeDomainCheckEnabled
      ? {
          outcome: "skipped",
          detail: "Cannot verify — the Horizon circuit breaker was open.",
          blocksValid: false,
        }
      : undefined,
  };
}

/**
 * Builds a result for a TLS/certificate verification failure connecting to
 * the configured Horizon endpoint (see `HorizonTlsError`). Kept distinct
 * from `horizonFailureResult` so the comment clearly attributes the
 * failure to the endpoint's transport/certificate configuration rather
 * than to the account or trustline being checked — this matters most for
 * private/enterprise Horizon mirrors, where a bad or expired certificate
 * is easy to misdiagnose as "the account isn't set up right."
 */
export function tlsFailureResult(
  message: string,
  config: CheckConfig,
): ValidationResult {
  const safeMessage = escapeMarkdownInline(
    sanitizeErrorMessageForComment(message),
  );
  const safeAssetCode = escapeMarkdownInline(normalizeAssetCode(config.assetCode));

  const checks: CheckResultItem[] = [
    {
      passed: false,
      label: "Horizon TLS / certificate verification",
      detail: safeMessage,
    },
    {
      passed: false,
      label: `${safeAssetCode} trustline`,
      detail: 'Check could not be completed — the Horizon TLS handshake failed before this account could be queried.',
    },
    {
      passed: false,
      label: 'XLM reserve',
      detail: 'Check could not be completed — the Horizon TLS handshake failed before this account could be queried.',
    },
  ];

  return {
    valid: false,
    reasonCode: "TLS_ERROR",
    accountFunded: false,
    trustlineExists: false,
    xlmBalance: "unknown",
    xlmReserveMet: false,
    assetBalance: "unknown",
    assetBalanceMet: false,
    checks,
    remediation:
      "TLS/certificate verification failed for the configured Horizon endpoint. " +
      "Check the endpoint certificate chain (especially for private mirrors) and retry.",
    failedCheckLabels: toFailedCheckCodes(checks),
    sponsorshipInfo: { numSponsoring: 0, numSponsored: 0 },
  };
}

/**
 * Builds a result for a rate-budget exhaustion failure (horizon_max_requests
 * exceeded). This is intentionally distinct from both:
 * - `horizonFailureResult` (Horizon API error or outage) — reason_code: HORIZON_ERROR
 * - `unfundedAccountResult` (Horizon 404) — reason_code: ACCOUNT_NOT_FUNDED
 *
 * A RATE_BUDGET_EXHAUSTED result always means the run was stopped by the
 * local request cap, *not* by any signal from Horizon about the account.
 * The account state is therefore genuinely unknown — fail closed.
 */
export function rateBudgetExhaustedResult(
  message: string,
  config: CheckConfig,
): ValidationResult {
  const safeMessage = escapeMarkdownInline(sanitizeErrorMessageForComment(message));
  const safeAssetCode = escapeMarkdownInline(normalizeAssetCode(config.assetCode));
  const assetBalanceCheckEnabled = Number(config.minAssetBalance ?? 0) > 0;

  const checks: CheckResultItem[] = [
    {
      passed: false,
      label: 'Horizon availability',
      detail: `Rate budget exhausted: ${safeMessage}`,
    },
    {
      passed: false,
      label: `${safeAssetCode} trustline`,
      detail: 'Check could not be completed — the rate budget was exhausted before account data could be retrieved.',
    },
    {
      passed: false,
      label: 'XLM reserve',
      detail: 'Check could not be completed — the rate budget was exhausted before account data could be retrieved.',
    },
  ];

  if (assetBalanceCheckEnabled) {
    checks.push({
      passed: false,
      label: `${safeAssetCode} minimum balance`,
      detail: 'Check could not be completed — the rate budget was exhausted before account data could be retrieved.',
    });
  }

  if (config.homeDomainCheckEnabled) {
    globalMetrics.incrementCounter('home_domain_skipped');
    globalMetrics.recordMetric('home_domain_check', 1, 'count', {
      outcome: 'skipped',
      mode: config.homeDomainCheckMode ?? 'warn',
    });
    checks.push({
      passed: true,
      label: 'SEP-0001 home domain',
      detail: 'Cannot verify issuer home domain — the rate budget was exhausted.',
    });
  }

  return {
    valid: false,
    reasonCode: 'RATE_BUDGET_EXHAUSTED',
    accountFunded: false,
    trustlineExists: false,
    xlmBalance: 'unknown',
    xlmReserveMet: false,
    assetBalance: 'unknown',
    assetBalanceMet: false,
    checks,
    remediation:
      'The configured `horizon_max_requests` budget was exhausted before the account check could complete. ' +
      'Increase `horizon_max_requests`, reduce polling frequency, or enable caching to avoid hitting the cap.',
    failedCheckLabels: toFailedCheckCodes(checks),
    sponsorshipInfo: { numSponsoring: 0, numSponsored: 0 },
  };
}

/** Subset of `HorizonAccount` needed to compute the protocol-accurate minimum balance. */
export interface SponsorAwareAccountFields {
  subentry_count: number;
  num_sponsoring?: number;
  num_sponsored?: number;
}

export interface ReserveRequirement {
  /** Final required balance: the greater of the protocol minimum and the configured floor. */
  required: number;
  actual: number;
  missing: string;
  met: boolean;
  /** Stellar protocol minimum computed from subentries and net sponsorship (CAP-0033). */
  protocolMinimum: number;
  /** The `min_xlm_reserve` input value, applied as a floor over the protocol minimum. */
  configuredFloor: number;
  subentryCount: number;
  numSponsoring: number;
  numSponsored: number;
}

/**
 * Computes the real Stellar protocol minimum balance for an account:
 * `(2 base reserves + subentries + num_sponsoring − num_sponsored) * base_reserve`.
 * Sponsored subentries don't count against the sponsoree's own reserve, and
 * subentries the account sponsors *for others* do — see CAP-0033. Clamped
 * to zero so a stale/inconsistent sponsorship snapshot can never go negative.
 */
export function computeProtocolMinReserve(
  account: SponsorAwareAccountFields,
): number {
  const numSponsoring = account.num_sponsoring ?? 0;
  const numSponsored = account.num_sponsored ?? 0;
  const reserveEntries =
    2 + account.subentry_count + numSponsoring - numSponsored;
  return Math.max(0, reserveEntries) * STELLAR_BASE_RESERVE_XLM;
}

/**
 * Builds the effective reserve requirement for an account: the Stellar
 * protocol minimum (sponsor-aware) with `configuredFloor` (`min_xlm_reserve`)
 * applied as a floor override, so maintainers can still require more than
 * the bare protocol minimum.
 */
export function buildReserveRequirement(
  configuredFloor: number,
  actual: number,
  account?: SponsorAwareAccountFields,
): ReserveRequirement {
  const protocolMinimum = account ? computeProtocolMinReserve(account) : 0;
  const required = Math.max(protocolMinimum, configuredFloor);
  return {
    required,
    actual,
    missing: formatXlmDeficit(required, actual),
    met: actual >= required,
    protocolMinimum,
    configuredFloor,
    subentryCount: account?.subentry_count ?? 0,
    numSponsoring: account?.num_sponsoring ?? 0,
    numSponsored: account?.num_sponsored ?? 0,
  };
}

/** Per-asset trustline check result for multi-asset validation. */
export interface AssetTrustlineResult {
  assetCode: string;
  assetIssuer: string;
  trustlineExists: boolean;
}

/**
 * Run trustline checks for multiple assets against an already-fetched account.
 * Returns per-asset results and an aggregate `allTrustlinesExist` flag.
 */
export function runMultiAssetChecks(
  account: HorizonAccount,
  assets: Array<{ assetCode: string; assetIssuer: string }>,
): { results: AssetTrustlineResult[]; allTrustlinesExist: boolean } {
  const results: AssetTrustlineResult[] = assets.map((a) => ({
    assetCode: a.assetCode,
    assetIssuer: a.assetIssuer,
    trustlineExists: hasTrustline(account, a.assetCode, a.assetIssuer),
  }));
  return {
    results,
    allTrustlinesExist: results.every((r) => r.trustlineExists),
  };
}

export interface ValidationGate {
  ready: boolean;
  totalChecks: number;
  passedChecks: number;
  failedChecks: number;
  failedLabels: string[];
}

/**
 * Build a machine-readable gate summary from the validation result.
 * This stays intentionally small so it can be consumed by comment output,
 * dashboards, or future release automation without re-parsing Markdown.
 */
export function buildValidationGate(result: ValidationResult): ValidationGate {
  const failedLabels = getFailedCheckLabels(result);
  const failedChecks = failedLabels.length;
  const totalChecks = result.checks.length;
  return {
    ready: failedChecks === 0,
    totalChecks,
    passedChecks: totalChecks - failedChecks,
    failedChecks,
    failedLabels,
  };
}

// ---------------------------------------------------------------------------
// Wave #32: Reusable workflow examples for trustline, reserve, StrKey,
// multi-asset validation checks (Issue #32)
// ---------------------------------------------------------------------------

/**
 * Reusable workflow: verify trustline existence for a specific asset.
 * Returns true if the account has an active trustline for the given asset code
 * and issuer, false otherwise.
 *
 * Usage in workflows:
 * ```yaml
 * - name: Verify USDC trustline
 *   run: |
 *     if check-trustline USDC ${ISSUER}; then
 *       echo "Trustline configured"
 *     fi
 * ```
 */
export function checkTrustlineExists(
  account: HorizonAccount,
  assetCode: string,
  assetIssuer: string,
): boolean {
  return hasTrustline(account, assetCode, assetIssuer);
}

/**
 * Reusable workflow: verify XLM reserve meets minimum threshold.
 * Returns true if native balance >= minReserve, false otherwise.
 *
 * Usage in workflows:
 * ```yaml
 * - name: Verify XLM reserve
 *   run: |
 *     if check-reserve ${ADDRESS} 1.5; then
 *       echo "Reserve met"
 *     fi
 * ```
 */
export function checkReserveMet(
  account: HorizonAccount,
  minReserve: number,
): boolean {
  const xlmBalance = getNativeBalance(account);
  const parsed = parseHorizonBalance(xlmBalance);
  return parsed >= minReserve;
}

/**
 * Reusable workflow: validate StrKey format for Stellar addresses.
 * Supports both G-addresses (accounts) and C-addresses (contracts).
 * Returns true if the address matches StrKey shape, false otherwise.
 *
 * Usage in workflows:
 * ```yaml
 * - name: Validate address format
 *   run: |
 *     if validate-strkey ${ADDRESS}; then
 *       echo "Valid StrKey"
 *     fi
 * ```
 */
export function validateStrKeyFormat(address: string): boolean {
  const trimmed = address.trim();
  if (trimmed.length !== 56) return false;

  const prefix = trimmed.charAt(0);
  if (prefix !== 'G' && prefix !== 'C') return false;

  // StrKey uses base32 alphabet: A-Z, 2-7
  const strKeyRegex = /^[GC][A-Z2-7]{55}$/;
  return strKeyRegex.test(trimmed);
}

/**
 * Multi-asset trustline check configuration.
 */
export interface MultiAssetConfig {
  assetCode: string;
  assetIssuer: string;
  required: boolean; // if false, check is optional (warning only)
}

/**
 * Reusable workflow: verify multiple asset trustlines in a single check.
 * Returns an array of results — one per asset — with pass/fail status.
 *
 * Usage in workflows:
 * ```yaml
 * - name: Verify multi-asset trustlines
 *   run: |
 *     check-multi-asset USDC,EURC ${USDC_ISSUER},${EURC_ISSUER}
 * ```
 */
export function checkMultiAssetTrustlines(
  account: HorizonAccount,
  assets: MultiAssetConfig[],
): Array<{
  asset: string;
  issuer: string;
  exists: boolean;
  required: boolean;
}> {
  return assets.map((cfg) => ({
    asset: cfg.assetCode,
    issuer: cfg.assetIssuer,
    exists: hasTrustline(account, cfg.assetCode, cfg.assetIssuer),
    required: cfg.required,
  }));
}

/**
 * Reusable workflow: calculate recommended XLM reserve for an account.
 * Formula: base account reserve (1 XLM) + (trustline count × 0.5 XLM per entry).
 *
 * Usage in workflows:
 * ```yaml
 * - name: Calculate reserve requirement
 *   run: |
 *     RESERVE=$(calculate-reserve ${TRUSTLINE_COUNT})
 *     echo "Recommended reserve: ${RESERVE} XLM"
 * ```
 */
export function calculateRecommendedReserve(trustlineCount: number): number {
  return (
    STELLAR_MIN_ACCOUNT_BALANCE_XLM + trustlineCount * STELLAR_BASE_RESERVE_XLM
  );
}

/**
 * Reusable workflow: check if account sponsor is configured.
 * Returns true if the account has a sponsor (num_sponsored > 0), false otherwise.
 *
 * Useful for DAO/treasury workflows where accounts may be sponsored to reduce
 * reserve requirements for contributors.
 *
 * Usage in workflows:
 * ```yaml
 * - name: Verify sponsorship
 *   run: |
 *     if check-sponsored ${ADDRESS}; then
 *       echo "Account is sponsored"
 *     fi
 * ```
 */
export function checkAccountSponsored(account: HorizonAccount): boolean {
  return (account.num_sponsored ?? 0) > 0;
}

/**
 * Reusable workflow example: comprehensive validation report combining all checks.
 * Produces a structured report for use in workflow decision steps or dashboard output.
 *
 * Usage in workflows:
 * ```yaml
 * - name: Generate validation report
 *   run: |
 *     REPORT=$(generate-validation-report ${ADDRESS})
 *     echo "$REPORT" > report.json
 * ```
 */
export interface ValidationReport {
  address: string;
  strKeyValid: boolean;
  accountFunded: boolean;
  xlmBalance: string;
  reserveStatus: {
    current: number;
    required: number;
    met: boolean;
    deficit: string;
  };
  trustlines: Array<{ asset: string; issuer: string; exists: boolean }>;
  sponsored: boolean;
  timestamp: string;
}

export function generateValidationReport(
  account: HorizonAccount,
  config: CheckConfig,
  additionalAssets: MultiAssetConfig[] = [],
): ValidationReport {
  const xlmBalance = getNativeBalance(account);
  const xlmParsed = parseHorizonBalance(xlmBalance);
  const trustlineCount = account.balances.filter(
    (b) => b.asset_type !== "native",
  ).length;
  const recommendedReserve = calculateRecommendedReserve(trustlineCount);

  const primaryTrustline = {
    asset: config.assetCode,
    issuer: config.assetIssuer,
    exists: hasTrustline(account, config.assetCode, config.assetIssuer),
  };

  const additionalTrustlineResults = checkMultiAssetTrustlines(account, additionalAssets).map(
    (r) => ({ asset: r.asset, issuer: r.issuer, exists: r.exists }),
  );

  return {
    address: account.account_id,
    strKeyValid: validateStrKeyFormat(account.account_id),
    accountFunded: true,
    xlmBalance,
    reserveStatus: {
      current: xlmParsed,
      required: Math.max(config.minXlmReserve, recommendedReserve),
      met: xlmParsed >= Math.max(config.minXlmReserve, recommendedReserve),
      deficit: formatXlmDeficit(
        Math.max(config.minXlmReserve, recommendedReserve),
        xlmParsed,
      ),
    },
    trustlines: [primaryTrustline, ...additionalTrustlineResults],
    sponsored: checkAccountSponsored(account),
    timestamp: new Date().toISOString(),
  };

}

export interface AssetBalanceRequirement {
  required: bigint;
  actual: bigint;
  missing: string;
  met: boolean;
}

export function buildAssetBalanceRequirement(
  required: bigint,
  actual: bigint,
): AssetBalanceRequirement {
  const met = actual >= required;
  return {
    required,
    actual,
    missing: formatStroops(met ? 0n : required - actual),
    met,
  };
}
