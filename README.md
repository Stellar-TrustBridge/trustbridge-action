# TrustBridge Action

[![CI](https://github.com/Stellar-TrustBridge/trustbridge-action/actions/workflows/ci.yml/badge.svg)](https://github.com/Stellar-TrustBridge/trustbridge-action/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**TrustBridge Action** is a GitHub Action that validates Stellar accounts before sensitive workflow steps — such as assigning bounty issues, granting repository access, or releasing payments. It queries the [Stellar Horizon API](https://developers.stellar.org/docs/data/apis/horizon), verifies that an account is funded, holds a trustline for a configured asset (USDC by default), and meets a minimum XLM reserve. Results are posted as a formatted comment on the GitHub issue with clear remediation steps.

The issue comment now includes a machine-readable validation gate summary so dashboard jobs and release automation can tell at a glance whether the run is ready or blocked.

---

## Why TrustBridge?

Open-source programs and DAOs often gate contributions on Stellar wallet readiness. Manual verification does not scale. TrustBridge automates the check at the moment an issue is assigned (or on demand), giving contributors immediate feedback and maintainers confidence that payout prerequisites are met.

| Problem | TrustBridge solution |
|--------|----------------------|
| Contributor assigned before wallet is ready | Runs automatically on `issues` → `assigned` |
| Unclear setup instructions | Posts a Markdown comment with ✅/❌ per check and links to Stellar Lab / LOBSTR |
| Silent CI failures | Configurable `fail_on_missing` to fail or warn |
| Custom assets / testnet | All Horizon and asset inputs are configurable |
| Re-runs spam the issue with duplicate comments | `sticky_comment` (default `true`) updates the previous TrustBridge comment in place |
| Comment update fails (deleted comment, rate-limit on PATCH) | Upsert falls back to creating a new comment — the run never fails due to a comment error |

## Release pipeline

The repository ships a dedicated `release` workflow (`.github/workflows/release.yml`) that runs the same lint, test, and build checks used in CI before a tag is considered release-ready. Use the release checklist in [docs/RELEASE_CHECKLIST.md](docs/RELEASE_CHECKLIST.md) before moving a `v*` tag. For guidance on whether a change requires a major version bump, see [docs/BREAKING_CHANGES.md](docs/BREAKING_CHANGES.md).

---

## Quick start

Add a workflow file (e.g. `.github/workflows/trustbridge.yml`) in the **consumer repository**:

```yaml
name: TrustBridge — Stellar wallet check

on:
  issues:
    types: [assigned]
  workflow_dispatch:
    inputs:
      stellar_address:
        description: 'Stellar G-address to validate'
        required: true

jobs:
  verify-stellar-account:
    runs-on: ubuntu-latest
    permissions:
      issues: write
      contents: read
    steps:
      - name: Resolve Stellar address
        id: address
        run: |
          if [ "${{ github.event_name }}" = "workflow_dispatch" ]; then
            echo "address=${{ github.event.inputs.stellar_address }}" >> "$GITHUB_OUTPUT"
          else
            # Example: read from issue body — customize for your project
            echo "address=GYOURCONTRIBUTORADDRESSHERE" >> "$GITHUB_OUTPUT"
          fi

      - name: TrustBridge check
        uses: Stellar-TrustBridge/trustbridge-action@v1
        with:
          stellar_address_input: ${{ steps.address.outputs.address }}
          github_token: ${{ secrets.GITHUB_TOKEN }}
          fail_on_missing: true
```

See [docs/USAGE.md](docs/USAGE.md) for advanced patterns (custom assets, [testnet campaign presets](docs/USAGE.md#testnet-campaign-presets), canary failover, extracting addresses from issue templates).

Running TrustBridge across many repos in an org? See [docs/USAGE.md#workflow_call-reusable-workflow](docs/USAGE.md#workflow_call-reusable-workflow) for a copy-paste `workflow_call` reusable workflow example instead of duplicating this job in every repo.

Collecting wallets via a GitHub Issue Form instead of a hardcoded address? See [docs/USAGE.md#extracting-stellar-addresses-from-issue-forms](docs/USAGE.md#extracting-stellar-addresses-from-issue-forms) for a ready-made form + extraction step.

---

## Inputs

| Input | Required | Default | Description |
| -------- | ---------- | --------- | ------------- |
| `stellar_address_input` | **Yes** | — | Stellar public key (G-address, 56 characters) to validate. Verified against the full StrKey policy (version byte + CRC-16/XMODEM checksum), not just the regex shape. |
| `github_token` | **Yes** | — | Token with `issues: write` to post comments (`GITHUB_TOKEN` is typical) |
| `network` | No | _(empty)_ | Stellar network preset (`"public"`, `"testnet"`). Automatically fills testnet Horizon & testnet USDC issuer. See [Testnet presets](docs/USAGE.md#testnet-campaign-presets). |
| `preset` | No | _(empty)_ | Campaign preset identifier (`"testnet"`, `"public"`). Alias for `network`. |
| `secondary_horizon_url` | No | _(empty)_ | Optional secondary or canary Horizon base URL for resilience failover. |
| `allow_cross_network_failover` | No | `false` | Allow failover between different Stellar networks (e.g. mainnet to testnet). Default `false`. |
| `horizon_url` | No | `https://horizon.stellar.org` | Horizon API base URL (use testnet URL for testing) |
| `asset_code` | No | `USDC` | Asset code for trustline verification |
| `asset_issuer` | No | `GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN` | Issuer address for the asset |
| `min_xlm_reserve` | No | `1.5` | Minimum native XLM balance required, applied as a floor over the Stellar protocol minimum computed from the account's subentries and sponsorship (see below). |
| `debug_mode` | No | `false` | Enable extra action logs for troubleshooting |
| `horizon_timeout_ms` | No | `15000` | Horizon request timeout in milliseconds |
| `sticky_comment` | No | `true` | Update TrustBridge's previous issue comment instead of posting a new one each run |
| `dashboard_webhook_url` | No | _(empty)_ | **Reserved — not wired.** HTTPS URL, alias for `webhook_url`. Setting it currently sends nothing. See [Reserved inputs](docs/USAGE.md#reserved-inputs). |
| `use_plugin_runner` | No | `false` | **Reserved — not wired.** `true`/`false`; intended to select the plugin-based check pipeline. Currently has no effect. See [Reserved inputs](docs/USAGE.md#reserved-inputs). |
| `onboarding_checklist` | No | `true` | Include an onboarding checklist (fund → trustline → verify balance) with live checkboxes in the issue comment |
| `wait_until_funded` | No | `false` | Poll Horizon until the account is funded instead of failing on the first 404 |
| `wait_until_funded_timeout_ms` | No | `120000` | Max time to poll for funding, in milliseconds (0-600000) |
| `wait_until_funded_interval_ms` | No | `5000` | Delay between funding polls, in milliseconds (1000-60000) |
| `horizon_url_fallback` | No | _(empty)_ | Optional fallback Horizon URL. When the primary `horizon_url` fails with a retryable non-404 error (429/502/503/504, timeout), TrustBridge retries the full request against this URL. Use for cross-region or multi-provider resilience. |
| `rpc_fallback_url` | No | `""` | Comma-separated secondary Horizon or RPC URLs to fail over to if primary node fails |
| `horizon_cache_ttl_ms` | No | `60000` | In-memory Horizon account cache TTL in milliseconds, used when `use_cache: true`. Cached results skip the network call entirely within the TTL window. Set to `0` to disable caching. Maximum 3,600,000 ms (1 hour). |
| `use_cache` | No | `false` | Cache successful Horizon account responses in job memory to minimize redundant calls. Disabled by default; account-not-found (404) responses are never cached. |
| `allow_cross_network_fallback` | No | `false` | Allow `horizon_url_fallback` / `rpc_fallback_url` to be used even when it resolves to a different Stellar network (public vs testnet) than `horizon_url`. Off by default so a misconfigured fallback can't silently return data for the wrong ledger. |
| `horizon_pin_fingerprint` | No | _(empty)_ | Optional TLS certificate fingerprint (SHA-256, colon-separated hex) to pin the Horizon endpoint certificate. When set, every Horizon request (primary and fallback) must present this certificate or the run fails with `TLS_ERROR`. Empty (default) disables pinning. |
| `log_inputs` | No | `false` | Emit a structured JSON log record of all resolved action inputs at run start. Stellar addresses and Horizon URLs are redacted (first-4…last-4) before the record is written to GitHub Actions log output. Useful for auditing which inputs were active during a run. |
| `trustbridge_config_path` | No | `.trustbridge.yml` | Path (relative to repository root, or absolute) to a consumer `trustbridge.yml` config file that can supply defaults for `horizon_url`, `asset_code`, `asset_issuer`, `min_xlm_reserve`, and other inputs. Explicit action inputs always override file values. The file is validated for SSRF-safe URLs, injection-clean strings, and secret field redaction before any value is used. Leave empty to skip the file entirely. |
| `network_passphrase` | No | `Public Global Stellar Network ; September 2015` | The expected Stellar network passphrase. Used to verify that the configured Horizon URL matches the intended network identity, ensuring that misconfigured combinations (like using the Public USDC issuer on the Testnet) fail fast. |
| `fail_on_missing` | No | `true` | `true` → `core.setFailed()`; `false` → warning only |
| `check_ledger_freshness` | No | `false` | Enable ledger freshness guard — warns (or fails) when Horizon is serving stale data |
| `max_ledger_lag_seconds` | No | `60` | Maximum allowed lag in seconds between latest ledger close time and wall clock |
| `ledger_freshness_fail_on_stale` | No | `false` | Hard-fail when Horizon is stale; default is warn-only |

Full input semantics and output reference: [docs/USAGE.md](docs/USAGE.md).

---

## Outputs

Every output below is declared in [`action.yml`](action.yml) and emitted by `toActionOutputs` in [`src/outputs.ts`](src/outputs.ts). All values are **strings**, as with any GitHub Actions output: booleans are `'true'` / `'false'`, numbers are numeric strings, and JSON outputs need `fromJSON(...)`. Outputs that do not apply to a run are set to an empty string `''`. New outputs are additive (MINOR) per [docs/BREAKING_CHANGES.md](docs/BREAKING_CHANGES.md#output-stability-contract). Removing or renaming one is a breaking change.

### Legacy outputs (v1 contract)

| Output | Type | Description |
| -------- | ------ | ------------- |
| `trustline_exists` | boolean (string) | `true` if the configured asset trustline exists |
| `xlm_balance` | string | Native XLM balance from Horizon (or `0` / `unknown`) |
| `account_funded` | boolean (string) | `true` if Horizon returned an active account |
| `comment_url` | string | URL of the created or updated issue comment when run in an issue context |
| `full_report_path` | string | Workspace path of the full report file written when the comment exceeded GitHub's size limit; empty otherwise |

### Audit and readiness outputs

| Output | Type | Description |
| -------- | ------ | ------------- |
| `ready` | boolean (string) | `true` only when every validation check passed. Use this as the single payout gate |
| `validated_at` | string (ISO-8601) | UTC timestamp of when the checks ran |
| `horizon_url` | string | Horizon base URL used for validation |
| `asset_code` | string | Asset code that was validated |
| `asset_issuer` | string | Asset issuer (G-account or Soroban C-contract) that was validated |
| `reason_code` | string (enum) | Machine-readable outcome, e.g. `SUCCESS`, `ACCOUNT_NOT_FUNDED`, `TRUSTLINE_MISSING`, `RESERVE_TOO_LOW`, `CLAWBACK_BLOCKED`, `RATE_BUDGET_EXHAUSTED`. Full catalog: [docs/ERROR_HANDLING.md](docs/ERROR_HANDLING.md#structured-error-catalog) and [`schemas/reason-codes.json`](schemas/reason-codes.json) |
| `checks_json` | string (JSON array) | Per-check `{label, passed, detail}` objects |

### Balance and sponsorship outputs

| Output | Type | Description |
| -------- | ------ | ------------- |
| `asset_balance` | string | Configured asset (e.g. USDC) balance from Horizon. `0` when there is no trustline, `unknown` on Horizon error |
| `native_balance` | string | Native XLM balance (alias of `xlm_balance`, 7-decimal Horizon string) |
| `num_sponsoring` | number (string) | Number of accounts this account sponsors |
| `num_sponsored` | number (string) | Number of accounts sponsoring this account |

### Badge outputs

| Output | Type | Description |
| -------- | ------ | ------------- |
| `badge_markdown` | string (Markdown) | Badge snippet for README embeds |
| `badge_url` | string (URL) | Shields.io badge URL reflecting the validation state |

### Timing outputs

| Output | Type | Description |
| -------- | ------ | ------------- |
| `timings_json` | string (JSON object) | Millisecond timings for every major phase |
| `timing_input_parse_ms` | number (string) | Input parsing duration (ms) |
| `timing_horizon_fetch_ms` | number (string) | Horizon fetch duration (ms) |
| `timing_checks_ms` | number (string) | Validation checks duration (ms) |
| `timing_comment_post_ms` | number (string) | Comment posting duration (ms) |
| `timing_total_ms` | number (string) | Total run duration (ms) |

### Network, assignee and integration outputs

| Output | Type | Description |
| -------- | ------ | ------------- |
| `network_passphrase_mismatch` | boolean (string) | `true` when the configured and Horizon-reported network passphrases differ |
| `expected_network_passphrase` | string | Configured or inferred network passphrase |
| `actual_network_passphrase` | string | Network passphrase reported by Horizon |
| `assignee_results_json` | string (JSON) | Result for the validated assignee, when one is available |
| `matrix_ready_map` | string (JSON object) | Map of assignee login → readiness, for matrix jobs |
| `friendbot_called` | boolean (string) | Whether Friendbot was called to fund a testnet account |
| `friendbot_success` | boolean (string) | Whether Friendbot funding succeeded |
| `friendbot_transaction_hash` | string | Friendbot funding transaction hash; empty when not called |
| `check_run_id` | string | ID of the GitHub Check Run when `use_check_runs` is `true`; empty otherwise |
| `check_run_conclusion` | string | Check Run conclusion (`success` / `failure`); empty when skipped |
| `conflict_report` | string (JSON object) | Merge-resolution conflict report; empty when no report was produced |
| `has_conflicts` | boolean (string) | `true` when any input conflict was detected |

### Multi-asset outputs (`assets_json`)

| Output | Type | Description |
| -------- | ------ | ------------- |
| `assets_trustline_status` | string (JSON array) | One `{asset_code, asset_issuer, trustline_exists, balance}` entry per additional asset; `[]` when none were checked |
| `trustlines_summary` | string | Human-readable count, e.g. `2 of 3 additional trustlines present` |

### Batch outputs (`stellar_addresses` / `assignee_address_map`)

These outputs are empty strings in single-address mode, not `0`. Guard with `!= ''` before you compare them to numbers.

| Output | Type | Description |
| -------- | ------ | ------------- |
| `batch_summary_json` | string (JSON object) | `{total, passed, failed, failures[], failureTaxonomy, clawbackStrictFailures, clawbackStrictMode}`. Each `failures[]` entry carries `address`, `reason`, `reasonCode` and `clawbackStrict` |
| `batch_passed_count` | number (string) | Addresses that passed every check |
| `batch_failed_count` | number (string) | Addresses that failed at least one check |

> **Removed from this table:** `check_account_funded`, `check_trustline`, `check_xlm_reserve` and `asset_balance_met` were listed here in earlier versions of this README. They were never declared in `action.yml` and are not emitted, so they always read as `''` in workflows. Use these instead:
>
> - `check_account_funded`: use `account_funded`
> - `check_trustline`: use `trustline_exists`
> - `check_xlm_reserve`: use `ready` plus `reason_code != 'RESERVE_TOO_LOW'`, or read the reserve entry in `checks_json`
> - `asset_balance_met`: use `ready` plus `reason_code`
>
> No shipped output was removed, so this is not a breaking change under [docs/BREAKING_CHANGES.md](docs/BREAKING_CHANGES.md).

Use outputs in downstream steps:

```yaml
- name: TrustBridge check
  id: trustbridge
  uses: Stellar-TrustBridge/trustbridge-action@v1
  with:
    stellar_address_input: ${{ steps.address.outputs.address }}
    github_token: ${{ secrets.GITHUB_TOKEN }}

- name: Continue only if funded
  if: steps.trustbridge.outputs.account_funded == 'true'
  run: echo "Account is active"
```

---

## Consumer trustbridge.yml config file

For repositories that run TrustBridge on many workflows or want to centralise defaults without duplicating inputs across workflow files, place a `.trustbridge.yml` at the repository root:

```yaml
# .trustbridge.yml — TrustBridge consumer config
horizon_url: https://horizon.stellar.org
horizon_url_fallback: https://horizon-alt.stellar.org  # optional
asset_code: USDC
asset_issuer: GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN
min_asset_balance: '10'
min_xlm_reserve: '1.5'
fail_on_missing: true
```

Values in the file are applied as **defaults** — any input set explicitly in the workflow step always wins. Unknown keys are silently ignored so the file stays forward-compatible.

### Security guarantees

Every field read from the file is validated through a strict security pipeline before it reaches the action runtime:

| Threat | Defence |
|--------|---------|
| **SSRF via Horizon/RPC URL** | `horizon_url`, `horizon_url_fallback`, and `rpc_fallback_url` are blocked if they target private IPs (10.x, 172.16-31.x, 192.168.x), loopback (127.x, `localhost`), link-local (169.254.x), or cloud-metadata endpoints (`169.254.169.254`, `metadata.google.internal`). `file://` URLs are also rejected. |
| **Shell injection via string fields** | `asset_code`, `asset_issuer`, and `min_xlm_reserve` are rejected if they contain shell meta-characters (`;`, `&`, `\|`, `` ` ``, `$`, `(`, `)`, `<`, `>`, `!`, `\`), newlines, or null bytes. |
| **Secret leakage** | Fields named `github_token`, `api_key`, `secret`, `password`, `token`, `private_key`, and `passphrase` are replaced with `***` in any diagnostic snapshot — their raw values are never logged. |
| **Path traversal** | A `trustbridge_config_path` that resolves outside the workspace root is rejected before the file is read. |
| **YAML bomb / prototype pollution** | The file is parsed with a minimal built-in line-by-line parser that supports only flat key/value pairs — no nested objects, lists, anchors, or aliases. |

If the file fails validation, the action **fails immediately** and surfaces every error so the workflow author can fix them all in one pass.

### Custom config path

Point to a non-default location with the `trustbridge_config_path` input:

```yaml
- uses: Stellar-TrustBridge/trustbridge-action@v1
  with:
    stellar_address_input: ${{ steps.address.outputs.address }}
    github_token: ${{ secrets.GITHUB_TOKEN }}
    trustbridge_config_path: config/trustbridge.yml
```

Set `trustbridge_config_path: ''` to skip the file entirely and rely only on explicit action inputs.

---

## Soroban contract asset issuers

`asset_issuer` normally holds a classic Stellar issuer address (`G...`). You can also pass a Soroban contract address (`C...`) instead — e.g. for a SEP-41 fungible token contract. TrustBridge strictly validates all `asset_issuer` inputs against the Stellar StrKey policy (must be exactly 56 characters, use the base32 alphabet, and start with `G` or `C`) during initialization. An invalid issuer fails the run immediately with a clear error instead of reaching Horizon or being written into the metrics/JSON output. Valid contract addresses are additionally recorded as a metric point (`asset_issuer_contract_validated`) tagged with the contract address, visible in the metrics summary logged under `debug_mode: true`.


---

## Horizon SSRF allowlist (Wave #20)

TrustBridge enforces a strict server-side-request-forgery (SSRF) block-list on every Horizon and RPC URL it accepts — whether from action inputs or a consumer `.trustbridge.yml` config file. Any URL that targets an address in the following categories is rejected immediately, **before** any HTTP call is made:

| Category | Example blocked addresses |
|----------|--------------------------|
| IPv4 loopback | `127.0.0.1`, `127.x.x.x` |
| IPv4 link-local | `169.254.x.x` |
| AWS instance metadata | `169.254.169.254` |
| GCP metadata | `metadata.google.internal` |
| Private class-A | `10.x.x.x` |
| Private class-B | `172.16.x.x` – `172.31.x.x` |
| Private class-C | `192.168.x.x` |
| IPv6 loopback | `::1`, `[::1]` |
| IPv6 link-local | `fe80::` |
| Bare localhost | `localhost` (any port) |
| `file://` protocol | `file:///etc/passwd` |

URLs with embedded credentials (e.g. `http://user:pass@192.168.1.1/`) are also blocked — the validator strips the userinfo component and checks the resolved host.

The block-list is exported as `SSRF_BLOCKED_PATTERNS` from `src/validation.ts` and is covered by a dedicated CI audit job (`ssrf-audit`) that runs on every push and pull request. A regression that removes or weakens any entry will break the build before a release is cut.

Legitimate public Horizon endpoints are always accepted:

```yaml
horizon_url: https://horizon.stellar.org          # mainnet
horizon_url: https://horizon-testnet.stellar.org  # testnet
horizon_url: https://horizon-futurenet.stellar.org
```

---

## Workflow Job Summary (Wave #27)

At the end of every run, TrustBridge writes a structured [GitHub Actions Job Summary](https://docs.github.com/en/actions/writing-workflows/choosing-what-your-workflow-does/workflow-commands-for-github-actions#adding-a-job-summary) to the `GITHUB_STEP_SUMMARY` file. The summary includes:

- Total runs and error count for the job
- Average Horizon fetch latency (ms)
- Unique HTTP failure codes encountered (e.g. `HTTP 429`, `HTTP 503`)
- A collapsible JSON artifact with the full metrics snapshot (tags stripped — no contract addresses or account IDs)

The summary is visible in the GitHub Actions UI under the "Summary" tab for any workflow run and is useful for diagnosing latency trends, retry storms, and systematic Horizon outages across a Wave without reading raw log output.

The summary is written via `core.summary` and is safe to call outside a GitHub Actions context (local dev, tests) — it no-ops silently when `GITHUB_STEP_SUMMARY` is not set.

---

## Sponsor-aware XLM reserve

Horizon account payloads include `subentry_count`, `num_sponsoring`, and `num_sponsored` (CAP-0033). TrustBridge uses these to compute the real Stellar protocol minimum balance instead of only comparing the native balance to a flat floor:

```
protocol minimum = (2 base reserves + subentries + num_sponsoring − num_sponsored) × 0.5 XLM
```

`min_xlm_reserve` is then applied as a **floor** over that computed minimum — the account must meet whichever is higher. This avoids two failure modes of a flat threshold: a contributor with sponsored trustlines being flagged "low reserve" when their own funds easily cover their actual requirement, and a contributor with several unsponsored subentries passing a flat check while actually below the real ledger minimum. The issue comment's "XLM reserve" line and `### Balances` section both explain the computed requirement (protocol minimum vs configured floor) alongside the balance. Horizon snapshots that omit `num_sponsoring` / `num_sponsored` (older accounts) are treated as `0` for both fields.

---

## Waiting for a contributor to fund their account

By default, TrustBridge checks the account once: if Horizon returns 404 (not funded), the run immediately posts an unfunded result. For workflows where a contributor is expected to fund their wallet moments after assignment (e.g. a bot nudges them to send XLM as part of onboarding), set `wait_until_funded: true` to poll instead of failing on the first miss:

```yaml
with:
  stellar_address_input: ${{ steps.address.outputs.address }}
  github_token: ${{ secrets.GITHUB_TOKEN }}
  wait_until_funded: true
  wait_until_funded_timeout_ms: 120000   # give up after 2 minutes
  wait_until_funded_interval_ms: 5000    # poll every 5 seconds
```

Only a Horizon 404 ("account not found") triggers a poll. Rate limits, timeouts, and other Horizon errors are not treated as "not yet funded" — they surface immediately as a failure result so a Horizon outage can't turn into a silent multi-minute hang.

---

## Auto wallet labels (Wave #31)

When `auto_wallet_labels: true` is set, TrustBridge applies a single state label to the issue after every check run:

| Label | When applied |
|-------|-------------|
| `wallet: funded` | Account active, trustline present, XLM reserve met |
| `wallet: unfunded` | Horizon returned 404 — account not yet created |
| `wallet: trustline-missing` | Account active but missing the required asset trustline |
| `wallet: reserve-low` | Account active + trustline present, but XLM balance below reserve |
| `wallet: horizon-error` | Non-404 Horizon error; wallet state could not be determined |

Stale wallet labels (from previous runs) are automatically removed before the new label is applied, so an issue always shows exactly one wallet state. Label failures (e.g. missing `issues: write` permission) are non-fatal — they emit a `core.warning` and do not block the validation result or comment.

```yaml
- name: TrustBridge check
  uses: Stellar-TrustBridge/trustbridge-action@v1
  with:
    stellar_address_input: ${{ steps.address.outputs.address }}
    github_token: ${{ secrets.GITHUB_TOKEN }}
    auto_wallet_labels: true
```

The label is derived from `deriveWalletLabel` in `src/horizon.ts` using this priority order: `horizon-error` → `unfunded` → `trustline-missing` → `reserve-low` → `funded`.

## Octokit metrics and JSON artifact (Wave #37)

Every GitHub API call made during a run (issue comment create/update, wallet label apply/remove) is instrumented by `OctokitMetrics` in `src/metrics.ts`. Each call records:

- Operation name (`issues.createComment`, `issues.addLabels`, etc.)
- HTTP status code and classified outcome (`success`, `auth_error`, `not_found`, `rate_limited`, `server_error`, `network_error`, `unknown`)
- Wall-clock latency in milliseconds
- Retry count
- ISO-8601 start timestamp
- Error message on failure

When `debug_mode: true` is set, the full JSON summary is emitted to `core.debug()` and is visible in the Actions log. The summary shape:

```json
{
  "totalCalls": 2,
  "successCount": 2,
  "failureCount": 0,
  "totalLatencyMs": 312,
  "averageLatencyMs": 156,
  "totalRetries": 0,
  "outcomeBreakdown": {
    "success": 2, "auth_error": 0, "not_found": 0,
    "rate_limited": 0, "server_error": 0, "network_error": 0, "unknown": 0
  },
  "operations": [
    { "operation": "issues.createComment", "statusCode": 201, "latencyMs": 180, "outcome": "success", ... },
    { "operation": "issues.addLabels",     "statusCode": 200, "latencyMs": 132, "outcome": "success", ... }
  ]
}
```

`403` responses with `x-ratelimit-remaining: 0` are classified as `rate_limited` (not `auth_error`) so dashboards can distinguish token exhaustion from permission failures.

## Resilience: circuit breaker, GitHub Check Run annotations, and Horizon mock matrix

### Circuit breaker (Wave #26)

The `CircuitBreaker` class in `src/resilience.ts` wraps any async operation with the standard three-state circuit-breaker pattern:

| State | Behavior |
|-------|----------|
| **closed** | Normal operation. Consecutive failures are counted. |
| **open** | Fast-fail. Requests throw `CircuitOpenError` immediately. A recovery timer controls transition to `half-open`. |
| **half-open** | A single probe request is allowed. Success (repeated `successThreshold` times) closes the circuit; failure re-opens it. |

State transitions are emitted as **GitHub Check Run annotations** (`core.warning` on open, `core.notice` on closed/half-open) so circuit trips and recoveries appear in the Actions summary panel without requiring `debug_mode: true`.

```typescript
import { CircuitBreaker } from './src/resilience';

const breaker = new CircuitBreaker({ failureThreshold: 5, recoveryTimeoutMs: 30_000 });
const result = await breaker.execute(() => fetchAccount(horizonUrl, address));
```

You can supply a custom `onStateChange` handler to integrate with external monitoring:

```typescript
const breaker = new CircuitBreaker({
  failureThreshold: 3,
  onStateChange: (from, to, reason) => myMonitor.record({ from, to, reason }),
});
```

### Check Run annotation helpers (Wave #26)

Four convenience helpers emit structured resilience events as Check Run annotations visible in the Actions summary:

| Helper | Level | When to use |
|--------|-------|-------------|
| `annotateRetry(attempt, delayMs, reason)` | `notice` | A retry has been scheduled |
| `annotateRateLimit(waitMs)` | `warning` | Horizon returned 429 |
| `annotateFallback(fallbackUrl, reason)` | `warning` | RPC fallback activated |
| `annotateCircuitOpen(consecutiveFailures)` | `error` | Circuit breaker opened |

### Horizon HTTP mock matrix (Wave #36)

`HttpMockMatrix` in `src/resilience.ts` provides deterministic per-scenario mock `fetch` functions for use in tests and local development — no live Horizon endpoint required:

```typescript
import { HttpMockMatrix } from './src/resilience';
import { fetchAccount } from './src/horizon';

// Test the rate-limit → retry path:
const fetchFn = HttpMockMatrix.build('flaky_then_success', { flakyFailCount: 2 });
const account = await fetchAccount(PRIMARY, address, { fetchFn, maxRetries: 3, cacheTtlMs: 0 });

// Test the primary-outage → fallback path:
const fetchFn2 = HttpMockMatrix.buildFallbackMatrix('server_error', 'success', PRIMARY);
const account2 = await fetchAccount(PRIMARY, address, { fetchFn: fetchFn2, horizonUrlFallback: FALLBACK });
```

Available scenarios:

| Scenario | Status | Notes |
|----------|--------|-------|
| `success` | 200 | Returns default or custom `accountPayload` |
| `not_found` | 404 | Triggers unfunded-account path |
| `rate_limit` | 429 | Includes `Retry-After` header (default `0` for instant test retries) |
| `server_error` | 503 | Retryable |
| `bad_gateway` | 502 | Retryable |
| `gateway_timeout` | 504 | Retryable |
| `timeout` | — | Rejects with `AbortError` when `AbortSignal` fires |
| `network_error` | — | Rejects with `ECONNREFUSED` |
| `flaky_then_success` | mixed | Fails `flakyFailCount` times then succeeds |
| `always_fail` | 503 | Never succeeds |

Use `HttpMockMatrix.buildFallbackMatrix(primaryScenario, fallbackScenario, primaryUrl)` to route different scenarios to primary vs. fallback URLs in a single mock.

## Resilience: in-memory cache and RPC fallback

TrustBridge ships with two opt-in resilience features that reduce round-trips to Horizon and survive single-region outages. Both are fully compatible with `wait_until_funded` and retry-on-rate-limit logic.

### In-memory Horizon account cache

Caching is **disabled by default** — set `use_cache: true` to opt in. Once enabled, account lookups are cached in memory for the rest of the job (60 s TTL by default, configurable via `horizon_cache_ttl_ms`). Subsequent checks for the same `(horizon_url, stellar_address)` pair return the cached response without issuing another HTTP call:

```yaml
with:
  # ...other inputs...
  use_cache: true
  horizon_cache_ttl_ms: 120000   # cache for 2 minutes within this job
```

Setting `horizon_cache_ttl_ms: 0` disables the cache entirely so every check reaches Horizon live. Account-not-found (404) responses are never cached, so a contributor who funds their account mid-job is picked up on the next check instead of being stuck behind a stale "unfunded" cache entry.

**Cache lifetime.** The cache lives only in the Node.js process heap for a single invocation of the action — it is created fresh when the step starts and discarded when the step exits. It is **in-run only**, never durable: it is not persisted to disk and never shared across separate steps, jobs, matrix legs, or workflow runs. Each `matrix` combination (e.g. different `horizon_url` per network, or different `stellar_address_input`) runs on its own runner/process with its own empty cache, so there is no cross-contamination risk between matrix legs by construction.

**Cache key isolation.** Entries are keyed on the normalized `(horizon_url, stellar_address)` pair (see `buildCacheKey` in `src/horizon.ts`), so two different Horizon endpoints or two different accounts never share a cache entry even if a `SimpleCache` instance were reused programmatically. Asset identity (`asset_code` / `asset_issuer`) is intentionally not part of the key: the cached value is the raw Horizon account response (all trustlines), which is not asset-interpreted, so matrix legs checking different assets against the same address safely share the cached account and independently derive their own trustline result from it.

**Cache metrics.** Every cache lookup records a `horizon_cache_hit` or `horizon_cache_miss` metric point (and counter) tagged with the same `horizonUrl` / `stellarAddress` key dimensions used for the cache entry — but the address tag is redacted to first-4/last-4 (e.g. `GA5Z...KZVN`) before it is recorded, so the metrics JSON export (visible via `debug_mode: true`) never leaks a full contributor address while still letting you distinguish hit/miss behavior per matrix leg.

### Horizon RPC fallback URL

For high-reliability workflows, point `horizon_url_fallback` at a second Horizon endpoint (e.g. a different region or an alternative provider):

```yaml
with:
  horizon_url: https://horizon.stellar.org
  horizon_url_fallback: https://horizon-alt.stellar.org   # e.g. Cloudflare, self-hosted
```

When the primary endpoint exhausts its retries on a retryable error (429 / 502 / 503 / 504 / network timeout), TrustBridge transparently re-runs the same request against the fallback URL before surfacing a failure. Account-not-found (404) is **not** retried on the fallback — a missing account on primary is treated as a missing account everywhere, consistent with `wait_until_funded` semantics. Caching is shared between primary and fallback (the cache key is keyed on primary URL), so a fallback success populates the cache for subsequent lookups.

**Network binding rule.** A G-address is valid on every Stellar network, so a fallback URL that resolves to a *different* network than the primary (public vs testnet, inferred from the URL) could silently return funded/trustline/reserve data for the wrong ledger instead of failing loudly. TrustBridge refuses a cross-network fallback by default and fails with the original primary error instead. Set `allow_cross_network_fallback: true` to opt into cross-network fallback anyway (e.g. deliberate multi-network setups):

```yaml
with:
  horizon_url: https://horizon.stellar.org
  horizon_url_fallback: https://horizon-testnet.stellar.org
  allow_cross_network_fallback: true   # opt in — primary and fallback are on different networks
```

---

## Structured input logging

When `log_inputs: true` is set, TrustBridge emits a single `core.info` line at run start containing a JSON record of every resolved action input:

```
[TrustBridge] action inputs: {"horizonUrl":"https://horizon.stellar.org","stellarAddress":"GAAA...AWHF",...}
```

Every Stellar address (`G…` / `C…`) and every Horizon/RPC URL that embeds an account path is redacted to its first-4 / last-4 characters (`GAAA...AWHF`) before the record is written. Non-sensitive scalar fields — `assetCode`, `minXlmReserve`, timeout values, boolean flags — are emitted verbatim. The record is always visible (not gated on `debug_mode`) whenever the opt-in is set, making it safe for audit trails and run comparisons without leaking contributor account data.

```yaml
with:
  stellar_address_input: ${{ steps.address.outputs.address }}
  github_token: ${{ secrets.GITHUB_TOKEN }}
  log_inputs: true   # emit redacted JSON artifact of all resolved inputs
```

---

## Debug logging and redaction

When `debug_mode: true` is set, TrustBridge emits detailed `core.debug` lines covering every stage of the Horizon client. A `### Metrics` block is also appended to the issue comment containing a machine-readable JSON summary of structural run metrics (no account addresses or balances).

When `debug_mode: true` is set, TrustBridge emits detailed `core.debug` lines covering every stage of the Horizon client:

| Debug event | Description |
|-------------|-------------|
| `Horizon cache lookup start` / `Horizon cache hit` / `Horizon cache miss` / `Horizon cache populate after… success` / `Horizon cache disabled (ttl=0)` | Caching pipeline. Cache keys, stats entries, and summary payloads are all redacted. |
| `Horizon fetch start` / `Horizon fetch success` | Fetch lifecycle, tagged with `endpointKind=primary\|fallback`. URL path and context addresses are masked. |
| `Horizon account not found (404)` | 404 response (never retried, never falls back). |
| `Horizon error response parsed` / `Horizon error response missing JSON body` | Non-2xx responses. Upstream `detail`, `title`, `type` strings are scanned and redacted before logging. |
| `Horizon retry scheduled` / `Horizon transport retry scheduled` | Transient HTTP or transport errors scheduled for retry. |
| `Horizon non-retryable HTTP error (exhausted retries)` / `Horizon transport error (exhausted retries)` | Primary endpoint giving up. |
| `Horizon RPC fallback skipped: primary and fallback resolve to different networks` | Fallback refused because `allow_cross_network_fallback` is not set and the fallback URL is on a different Stellar network than the primary. |
| `Horizon RPC fallback: primary exhausted, switching to fallback URL` | Start of fallback attempt. Primary error message and both URLs are redacted. |
| `Horizon RPC fallback succeeded` / `Horizon RPC fallback exhausted` | Fallback outcome. Both primary and fallback status/message fields are redacted on exhaustion. |

**Redaction policy.** Every Stellar G-address / C-address, every Horizon account URL, every cache key that embeds an address, and every free-form upstream string that could contain an address is run through the `StructuredLogger` redaction pipeline before any line reaches GitHub Actions log output. The policy is: addresses are masked to `first4…last4` (e.g. `GA5Z…KZVN`), hostnames and paths are preserved so operators can verify *which* Horizon instance was called without leaking contributor account data. Sensitive account fields — raw balance numbers, sequence numbers, sponsor counts, the full `balances` array — are never placed in debug context; only aggregate structural summaries (`balancesCount`, `creditTrustlineCount`, `hasNativeBalance`, `subentryCount`) are emitted alongside the redacted address. Refer to [src/logger.ts](src/logger.ts) (`redactStellarAddress`, `redactHorizonUrl`, `redactContext`, `redactString`) and the safe-context helpers in [src/horizon.ts](src/horizon.ts) (`safeHorizonContext`, `safeAccountSummary`) for the exact implementations.

---

## Example issue comment

When checks fail, TrustBridge posts a comment like:

```markdown
## TrustBridge — Stellar Account Check

Checked account: `GABC...XYZ`
Horizon: `https://horizon.stellar.org`
Asset: **USDC** · Issuer: `GA5ZSEJ...KZVN`

### Results

- ❌ **Account funded** — Account `GABC...` was **not found** on Horizon...
- ❌ **USDC trustline** — Cannot verify trustline until the account exists.
- ❌ **XLM reserve** — Cannot verify XLM balance...

### Balances

- **XLM balance:** `0 XLM`
- **Minimum required:** `1.5 XLM`

### Setup cost estimate

- Stellar minimum account balance: **1 XLM**
- Base reserve per trustline: **0.5 XLM**
- Typical minimum to fund account + one trustline: **~1.5 XLM**

### Add a trustline

- [View account on Stellar Laboratory](https://laboratory.stellar.org/...)
- [Open Transaction Builder (Change Trust)](https://laboratory.stellar.org/#txbuilder?network=public)
- [LOBSTR wallet](https://lobstr.co/)

### Remediation

Activate `GABC...` by sending at least **1 XLM**...

### Configuration summary

| Input | Value |
| --- | --- |
| `fail_on_missing` | `true` — step fails on missing checks |
| `sticky_comment` | `true` — upserts prior comment |
| `wait_until_funded` | `false` (default) |

### Action outputs reference

_Use these output names in downstream workflow steps via `steps.<id>.outputs.<name>`._

| Output | Value in this run | Description |
| --- | --- | --- |
| `account_funded` | `false` | Whether the account exists on the Stellar network (from `action.yml`) |
| `trustline_exists` | `false` | Whether the **USDC** trustline is configured (from `action.yml`) |
| `xlm_balance` | `0` | Native XLM balance reported by Horizon (from `action.yml`) |
| `comment_url` | _set after posting_ | URL of this issue comment (from `action.yml`) |

---
_Posted by [trustbridge-action](https://github.com/Stellar-TrustBridge/trustbridge-action)_
```

---

## How it works

```mermaid
flowchart TD
  A[GitHub issues.assigned or workflow_dispatch] --> B[Read action inputs]
  B --> C{Valid G-address?}
  C -->|No| D[Fail fast]
  C -->|Yes| E[GET Horizon /accounts/{address}]
  E --> F{Response}
  F -->|404, wait_until_funded=false| G[Unfunded account result]
  F -->|404, wait_until_funded=true| W{Timeout budget left?}
  W -->|Yes| WS[Sleep poll interval] --> E
  W -->|No| G
  F -->|429/503/timeout| H[Retry with backoff]
  H --> E
  F -->|200| I[Run trustline + XLM checks]
  G --> J[Format Markdown comment]
  I --> J
  J --> K[Post issue comment]
  K --> L{All checks pass?}
  L -->|Yes| M[Success + set outputs]
  L -->|No| N{fail_on_missing?}
  N -->|true| O[setFailed]
  N -->|false| P[warning]
```

Deep dive: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

---

## Repository layout

```
trustbridge-action/
├── action.yml              # Action metadata and inputs/outputs
├── src/
│   ├── index.ts            # Entrypoint — orchestrates the run
│   ├── horizon.ts          # Horizon HTTP client
│   ├── checks.ts           # Validation logic
│   └── comment.ts          # Issue comment formatting
├── __tests__/              # Jest unit tests
├── docs/                   # Extended documentation
├── .github/workflows/ci.yml
├── README.md
└── CONTRIBUTING.md
```

Details: [docs/STRUCTURE.md](docs/STRUCTURE.md).

---

## Development

```bash
git clone https://github.com/Stellar-TrustBridge/trustbridge-action.git
cd trustbridge-action
npm ci
npm test               # unit tests
npm run test:coverage  # unit tests + Jest coverage gate + comment golden snapshot verification
npm run lint           # ESLint
npm run build          # compile TypeScript → dist/
```

### Node.js runtime support

| Version | Status | Notes |
|---------|--------|-------|
| **Node 24 LTS** | ✅ Tested & supported | Matches `runs.using: node24` in `action.yml` and `engines` in `package.json` |
| Node 22 and older | ❌ Not supported | Node 20 is end-of-life; CI no longer runs on these versions |

Consumers do not install Node themselves: the runner supplies it. Self-hosted
runners must be **v2.327.1 or later** to run `node24` actions; GitHub-hosted
runners already are.

### Comment Golden Snapshots & Coverage Gates

- **Comment Golden Snapshots**: TrustBridge enforces golden snapshots for Markdown issue comments (`__tests__/comment.test.ts`) across success and failure paths to prevent formatting regressions during active Waves and release cycles.
- **Jest Coverage Gate**: Enforced in CI via the dedicated `test-coverage` job running `npm run test:coverage`. Thresholds live in `jest.config.js` — strict statement, branch, function, and line coverage for `src/horizon.ts` (fetch, retries, caching, RPC fallback) and globally.

### Test Coverage (Wave #39 & #32)

The test suite includes comprehensive fuzz/property tests and reusable workflow validation:

- **Parser Fuzz Tests** (`__tests__/parser-fuzz.test.ts`): Property-based tests for all parser functions (address validation, numeric parsing, YAML parsing, markdown escaping, logger redaction) with malicious input patterns, boundary cases, and performance benchmarks.
- **e2e Parser Harness** (`__tests__/e2e-parser-harness.test.ts`): End-to-end tests with HTTP mocks exercising the full parser → validation → comment formatting pipeline, including malformed Horizon responses, rate limits, and 100+ contributor scale simulation.
- **Reusable Workflows** (`__tests__/reusable-workflows.test.ts`): Tests for workflow helper functions including trustline checks, reserve validation, StrKey format verification, multi-asset validation, and sponsorship detection.

### Test Coverage (Wave #38 & #30)

Integration tests for the `posting_mode` dry-run path and dashboard webhook harness:

- **Index integration tests** (`__tests__/index.test.ts`): Full jest.mock suite covering independent `posting_mode` and `comment_mode` resolution, dashboard webhook payload content and failure handling, Soroban C-address fast-fail validation, SEP-0007 deep link inclusion, `fail_on_missing` across all modes, and scale output independence.
- **Workflow sanity tests** (`__tests__/workflow.test.ts`): YAML structure assertions for `ci.yml`, `release.yml`, and `action.yml` confirming lint/test/build gates and Wave #30/#38 inputs.

Contributing guidelines: [CONTRIBUTING.md](CONTRIBUTING.md).

---

## Error handling

TrustBridge handles common failure modes from Horizon and invalid input:

| Scenario | Behavior |
|----------|----------|
| Invalid G-address | Fails before Horizon call |
| Account not found (404) | `account_funded=false`, remediation comment. 404 is **not** retried or fallen back. |
| Horizon 429 / 502 / 503 / 504 / timeout | Per-endpoint exponential backoff retries. If `horizon_url_fallback` is set and primary exhausts retries, transparently retries against fallback. |
| Cached account lookup | Returns cached response (no HTTP call); cache keys, stats, and summaries are redacted in debug output. |
| Account with zero trustlines | Trustline check fails with specific message |
| Comment post failure | Warning logged; check result still applied |
| Sticky comment update fails (deleted, rate-limited) | Falls back to creating a new comment; warning logged |

Full matrix: [docs/ERROR_HANDLING.md](docs/ERROR_HANDLING.md).

---

## Documentation index

Full index: [docs/README.md](docs/README.md)

| Document | Purpose |
|----------|---------|
| [README.md](README.md) | Overview, quick start, inputs/outputs (this file) |
| [docs/USAGE.md](docs/USAGE.md) | Workflow recipes and configuration examples |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | System design, data flow, module responsibilities |
| [docs/PLUGIN_ARCHITECTURE.md](docs/PLUGIN_ARCHITECTURE.md) | Plugin API semver and compatibility negotiation policy |
| [docs/COMMENT_GUIDE.md](docs/COMMENT_GUIDE.md) | Comment formatting and result reason wrapping |
| [docs/STRUCTURE.md](docs/STRUCTURE.md) | File and directory reference |
| [docs/ERROR_HANDLING.md](docs/ERROR_HANDLING.md) | Error cases and retry behavior |
| [docs/BREAKING_CHANGES.md](docs/BREAKING_CHANGES.md) | Versioning policy — breaking vs safe changes, `@v` tag expectations, deprecation process |
| [docs/DEPENDABOT.md](docs/DEPENDABOT.md) | Dependabot compatibility policy, `dist/` rebuilding, maintainer checklist |
| [CONTRIBUTING.md](CONTRIBUTING.md) | How to contribute, PR checklist, release process |
| [mock/horizon/README.md](mock/horizon/README.md) | Mock Horizon server for offline local development |

---

## License

MIT — see [LICENSE](LICENSE).

---

## Acknowledgments

Built for the Stellar open-source ecosystem. Horizon data provided by the [Stellar Development Foundation](https://stellar.org). Wallet setup links reference [Stellar Laboratory](https://laboratory.stellar.org) and [LOBSTR](https://lobstr.co/).

## Handsoff notes

<!-- handsoff-issue-493 -->
- #493: Align org-defaults composite with root action inputs

<!-- handsoff-issue-770 -->
- #770: Harden validation.ts for empty stellar_addresses JSON and oversized maps

<!-- handsoff-issue-1133 -->
- #1133: Declare the sep0007_* and sep0010_* inputs in action.yml

<!-- handsoff-issue-1142 -->
- #1142: Raise branch coverage of logger.ts from 77.72% to at least 85%

<!-- handsoff-issue-1157 -->
- #1157: Raise branch coverage of webhook.ts from 87.69% to at least 85%

<!-- handsoff-issue-1099 -->
- #1099: Add tests for getSorobanContractFixture and fetchSorobanNetworkPassphrase

<!-- handsoff-issue-1100 -->
- #1100: Add tests for buildSnoozeSuppressionLogContext

<!-- handsoff-issue-1164 -->
- #1164: Add a dedicated test file for reasonCodes.ts helpers

<!-- handsoff-issue-1139 -->
- #1139: Raise branch coverage of soroban.ts from 73.1% to at least 85%

<!-- handsoff-issue-1161 -->
- #1161: Raise branch coverage of markdown.ts from 89.91% to at least 85%
