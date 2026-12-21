



# Plugin Architecture

This document describes how TrustBridge discovers, loads, and runs third-party
plugins. It is intended for plugin authors and operators who rely on plugin
behavior in CI.

Clarified whether plugins may perform network I/O, which hosts are allowlisted, and how SSRF controls apply. Add a negative test if enforcement exists.

## Overview

Plugins are discovered by `src/pluginLoader.ts`, described by the `Plugin`
interface in `src/plugin.ts`, and executed by `src/pluginRunner.ts`. The runner
is responsible for enforcing two boundaries that keep a single misbehaving
plugin from poisoning an entire run:

1. **Timeout boundary** — every plugin invocation is bounded by a configured
wall-clock budget. A plugin that exceeds its budget fails closed with a
stable error instead of being treated as passing.
2. **Isolation boundary** — a plugin that throws or times out is recorded as a
failure for that plugin only. Unrelated account validation continues and its
results are not aborted or corrupted.

Neither boundary is a true OS-level sandbox — see
[Resource limits](#resource-limits) for what is and is not enforced.

## Enabling the plugin runner

The `use_plugin_runner` input (default `"false"`, accepts `"true"`/`"false"`) is
reserved for switching the action to this pipeline. It is **not wired yet**:
`src/index.ts` always calls `runAccountChecks`, so `"true"` has no effect. The
runner is usable today only as a library. See
[Reserved inputs](USAGE.md#reserved-inputs).

## Plugin contract

A plugin implements the `Plugin` interface from `src/plugin.ts`. The runner
invokes the plugin and collects its results. Plugins must not assume they are
the only plugin running; they should treat their inputs as read-only and return
structured results.

## Built-in plugins

`src/corePlugins.ts` registers these plugins (in this order) before any user
plugin is loaded by `src/pluginLoader.ts`. The list is frozen by
`__tests__/core-plugins-freeze.test.ts`: adding, removing, renaming or
reordering a core plugin fails CI until this table is updated too.

| Order | Plugin id | Label |
|---|---|---|
| 1 | `trustbridge/account-funded` | Account funded |
| 2 | `trustbridge/trustline` | Trustline |
| 3 | `trustbridge/xlm-reserve` | XLM reserve |
| 4 | `trustbridge/home-domain` | SEP-0001 home domain |

User plugins must not reuse a `trustbridge/` id; the `trustbridge/` prefix is
reserved for built-in checks. This is enforced by `src/pluginLoader.ts`
(reason `reserved_id`) — see [Plugin id naming and collisions](#plugin-id-naming-and-collisions-issue-918).

<!-- core-plugins:start -->
| Export | Plugin id | Label |
|---|---|---|
| `accountFundedPlugin` | `trustbridge/account-funded` | Account funded |
| `trustlinePlugin` | `trustbridge/trustline` | Trustline |
| `xlmReservePlugin` | `trustbridge/xlm-reserve` | XLM reserve |
| `homeDomainPlugin` | `trustbridge/home-domain` | SEP-0001 home domain |
<!-- core-plugins:end -->

Table above is machine-checked by `__tests__/plugin.test.ts`: export names
must resolve to the same plugin objects as `corePlugins`, in order.

### Why registration order matters

`runPlugins()` (`src/pluginRunner.ts`) does not reorder anything: it runs
every plugin from `registry.list()` and writes one `CheckResultItem` per
plugin into `ValidationResult.checks[]`, **in registration order**. Nothing
downstream re-sorts that array:

- `formatCommentBody` (`src/comment.ts`) renders one comment line per entry
  of `checks[]`, top to bottom, in that order.
- the SARIF exporter (`src/sarif.ts`, `result.checks.map(...)`) emits one
  SARIF `result` per entry, in that order.

So the order `corePlugins` is declared in is the order assignees read check
rows in a Wave comment and the order a SARIF consumer sees results — even
though every plugin's pass/fail outcome is computed completely
independently of the others (there is no actual early-exit short-circuit in
`runPlugins`; each plugin always runs). A reorder of `corePlugins` changes
no outcome, but it reshuffles every downstream row and SARIF result, which
Wave CI diffing and assignee tooling can mistake for a real regression. That
is the "short-circuiting" risk this section and its tests guard against: not
that a later check stops running, but that *where a check's row lands*
silently depends on array order that is easy to disturb with an innocuous
edit (e.g. inserting a new plugin in the middle of the array instead of at
the end).

**Enforcement:** `__tests__/core-plugins-freeze.test.ts` locks `corePlugins`
against the table above, and `__tests__/core-plugins-golden-order.test.ts`
locks it a second time against the standalone golden fixture
`__tests__/__golden__/core-plugin-order.json`. Either test fails if a core
plugin is added, removed, renamed, or reordered without updating both the
table and the golden file in the same change — so a reorder is always an
explicit, reviewed decision instead of an accidental side effect of an
unrelated edit.

## Timeout behavior

Plugins are synchronous by contract (`CheckPlugin.run` returns, it does not
return a `Promise`). When a plugin's `run()` call returns after exceeding its
configured timeout, the runner:

- records a failure result for that plugin with a clear, stable
  ``timed out after <N>ms`` error message instead of the plugin's own result,
- continues processing the remaining plugins and account validation.

**This is a post-hoc measurement, not preemptive cancellation.** The runner
times how long the synchronous call took *after it returns* — it has no way
to interrupt a plugin that is still running, because JavaScript's single
thread cannot forcibly suspend another synchronous call on the same thread.
A plugin with an infinite loop (or any call that never returns, such as a
blocking network request with no client-side timeout) still hangs the job
indefinitely; the timeout boundary only protects against a plugin that is
merely *slow* and eventually returns. Keep plugin logic non-blocking and
avoid any I/O without its own timeout.

### Configuring the budget

- `options.timeoutMs` passed to `runPlugins()` sets the default budget for
  every plugin (`DEFAULT_PLUGIN_TIMEOUT_MS` = 5000ms when omitted).
- A plugin may declare its own `timeoutMs` field (`CheckPlugin.timeoutMs`),
  which overrides the runner-wide default for that plugin only — useful for
  a plugin that is known to need more (or less) time than average without
  loosening the budget for every other plugin.

Operators should size timeouts to their slowest expected plugin while keeping
them short enough that a hung plugin cannot stall the job.

## Resource limits

TrustBridge plugins run **in-process**, in the same Node.js runtime and
GitHub Actions job as the action itself — there is no subprocess, container,
or worker-thread sandbox around a plugin's `run()` call. This is a deliberate
v1 simplicity trade-off (see "Execute the check synchronously" in
`src/plugin.ts`), and it means the resource boundaries work differently from
what "sandbox" might suggest:

| Resource | Enforced by | What actually happens |
|---|---|---|
| Wall clock | `pluginRunner.ts` (`options.timeoutMs` / `plugin.timeoutMs`) | A plugin whose `run()` call returns late fails closed for that plugin, as described above. Not preemptive — see the caveat above. |
| CPU | Not enforced by TrustBridge | A plugin shares the single Node.js thread with the action and every other plugin. A CPU-heavy plugin slows down (and, if it never yields, can stall) the whole job; the GitHub Actions runner's own CPU allocation (2-core on standard Linux runners at the time of writing) is the only ceiling. |
| Memory | Not enforced by TrustBridge | A plugin shares the action's V8 heap. A plugin that allocates excessively can trigger an out-of-memory crash of the whole job (not just that plugin), or get killed by the runner's own memory limit. There is no per-plugin memory cap or accounting. |

**Fail-closed behavior in practice:**

- **Exceeds its wall-clock budget but returns:** fails closed — recorded as
  a failed check for that plugin only; every other plugin and core check
  still runs and reports normally (see "Isolation behavior" below).
- **Exceeds CPU/memory enough to crash the Node process, or never returns
  at all:** there is no fail-closed outcome — the whole job fails (killed by
  the runner), because nothing short of process-level isolation can recover
  from that. Review third-party plugin code before registering it; the
  timeout boundary is not a substitute for that review.

A future version could move plugin execution into a worker thread or
subprocess to add real CPU/memory isolation; that is out of scope for the
synchronous, in-process v1 contract described here (see
[ARCHITECTURE.md — Extension points](ARCHITECTURE.md#extension-points)).

## Isolation behavior

Failures are scoped per plugin. A thrown error or timeout from one plugin does
not abort the run and does not alter the results produced by other plugins.
This fail-closed, per-plugin isolation is what allows unreliable third-party
checks to be included without risking unrelated account validation.

## Enabling external plugins

Set both inputs. The path list is the allowlist: nothing else is loaded.

```yaml
with:
  use_plugin_runner: true
  trustbridge_plugins_path: plugins/kyc.cjs,plugins/region.mjs
```

- If `use_plugin_runner` is not `true`, no plugin is loaded and the run logs a warning.
- Plugins must be JavaScript (`.cjs`, `.js` or `.mjs`). The Action runs on Node 20, which cannot load `.ts` files, so compile TypeScript plugins first.
- The built-in checks always run. Plugin checks are added to the result and can fail it, but cannot turn a failed result into a pass. When a plugin is the only failure, `reason_code` is `FAILED`.
- `run()` must return `{ passed, detail }` synchronously. Any other value, including a Promise, fails that check.
- Plugins run for `stellar_address_input` only, not for batch rows. For an unfunded account `ctx.account` is `null`. They do not run when Horizon could not be reached.

## Plugin loading and security

Plugins are loaded by `src/pluginLoader.ts`. The loader enforces several
security checks before a plugin file is imported:

1. **Path must be relative** — absolute paths are rejected with reason
   `path_traversal`.
2. **Lexical path must stay inside the workspace root** — the check respects path
   separators (`/ws-evil` is not inside `/ws`); `../` segments that escape the workspace root are rejected with reason `path_traversal`.
3. **Realpath must stay inside the workspace root** — after confirming the file
   exists, the loader calls `fs.realpathSync` to resolve any symlinks or
   Windows junctions and checks that the resolved path is still under the
   workspace root. A symlink (or junction) whose target lands outside the
   workspace root is rejected with reason `symlink_escape`. This prevents
   attackers from placing a symlink inside the workspace that points to an
   untrusted file outside it. A symlink whose target is still inside the
   workspace is accepted.
4. **Path must resolve to a regular file** — directories and other special
   files are rejected with reason `not_file`.
5. **Module must export a valid `CheckPlugin` interface** — missing `id`,
   `label`, or `run()` are rejected with reason `invalid_export`.
6. **Plugin id must be well formed** — empty, longer than 128 characters, or
   containing whitespace/control characters is rejected with reason
   `invalid_id` (Issue #918).
7. **Plugin id must not collide** — see below; collisions fail closed.

### `PluginLoadError` reason codes

| Reason | Meaning |
|---|---|
| `path_traversal` | Path is absolute or escapes the workspace root lexically |
| `symlink_escape` | Realpath of the file or a directory component resolves outside the workspace root (symlink/junction escape) |
| `not_found` | File does not exist at the resolved path |
| `not_file` | Path resolves to a directory or non-regular file |
| `load_failed` | Module threw an error during `import()` |
| `invalid_export` | Module export does not match the `CheckPlugin` interface |
| `invalid_id` | Plugin `id` is empty, longer than 128 characters, or contains whitespace/control characters |
| `duplicate_id` | Two allowlisted plugins export the same `id` (case-insensitive), or an external id is already registered |
| `reserved_id` | An external plugin uses the reserved `trustbridge/` namespace or a core plugin id |

`path_traversal`, `symlink_escape`, `not_found`, `not_file`, `load_failed`,
`invalid_export`, and `invalid_id` are **isolated**: `loadPluginsFromAllowlist`
logs a warning, skips that plugin, and keeps loading the rest.
`duplicate_id` and `reserved_id` **fail closed**: loading throws and no partial
plugin list is returned, because a silently dropped or shadowed check would
vanish from the Wave readiness gate.

## Plugin id naming and collisions (Issue #918)

**Naming convention.** Use `<owner>/<check-name>` in lower-case kebab-case,
for example `acme/kyc-verified` or `wave-org/payout-region`. The owner
segment should be your GitHub org or another namespace you control, so ids
from different authors never clash. Ids are compared **case-insensitively**:
`acme/KYC` and `acme/kyc` are the same id.

**Reserved namespace.** `trustbridge/` (any case) belongs to the built-in
checks in `src/corePlugins.ts`. An external plugin with an id such as
`trustbridge/trustline` or `TrustBridge/new-check` is rejected with
`reserved_id` before it can shadow a core check. Pass `CORE_PLUGIN_IDS` (or
any other ids you have already registered) as `reservedIds` to reserve more.

**Collisions fail closed.** Two plugins that resolve to the same id are never
deduplicated silently:

| Collision | Where it is caught | Reason |
|---|---|---|
| Two allowlisted files export the same id | `loadPluginsFromAllowlist` | `duplicate_id` |
| Ids differ only by case | `loadPluginsFromAllowlist` / `registerExternalPlugins` | `duplicate_id` |
| The same path listed twice in the allowlist | `loadPluginsFromAllowlist` | `duplicate_id` |
| External plugin uses a core id or `trustbridge/` | `loadPluginsFromAllowlist` / `registerExternalPlugins` | `reserved_id` |
| External id already in the target registry | `registerExternalPlugins` | `duplicate_id` |

Because the allowlist is sorted before loading, the plugin reported in
`pluginPath` is always the one that sorts later, whatever order the workflow
listed the paths in.

`PluginRegistry.register()` keeps its first-wins, idempotent behaviour for
core registration. To add external plugins to a registry that already holds
the core plugins, use `registerExternalPlugins(registry, plugins)`: it checks
every plugin first and registers nothing if any of them collides.

```ts
import { registerCorePlugins, CORE_PLUGIN_IDS } from './corePlugins';
import { loadPluginsFromAllowlist, registerExternalPlugins } from './pluginLoader';
import { defaultRegistry } from './plugin';

registerCorePlugins();
const external = await loadPluginsFromAllowlist({
  workspaceRoot: process.env.GITHUB_WORKSPACE!,
  allowedPluginPaths: ['plugins/kyc.cjs'],
  reservedIds: CORE_PLUGIN_IDS,
});
registerExternalPlugins(defaultRegistry, external); // throws on any collision
```

Example error:

```
PluginLoadError: Reserved plugin id "trustbridge/trustline": plugins/shadow.cjs uses an id reserved for built-in TrustBridge checks. Use your own namespace, e.g. "<org>/<check-name>".
```

## Plugin tests

Unit tests under `__tests__/plugin.test.ts` cover the plugin runner's happy
path, the timeout boundary (a slow plugin that returns late fails closed
with a stable error, including the per-plugin `timeoutMs` override — Issue
#797), and the isolation boundary (a failing or timing-out plugin does not
abort or corrupt results for unrelated validation). When changing runner
behavior, keep `src/pluginRunner.ts`, `src/plugin.ts`, and the tests
consistent.

The plugin loader tests under `__tests__/plugin-loader.test.ts` cover:

- Happy path: a valid plugin loads and runs.
- Path traversal via `../` segments.
- Absolute path rejection.
- Symlink escape: a symlink inside the workspace whose target is outside the
  workspace is rejected with reason `symlink_escape`.
- Windows junction escape: a directory junction inside the workspace that
  points to an outside directory causes any file accessed through it to be
  rejected with reason `symlink_escape`.
- Safe intra-workspace symlinks: symlinks whose targets remain inside the
  workspace are accepted.
- Failure isolation: a bad plugin in the allowlist is skipped; remaining
  plugins still load.
- Duplicate id detection.

## Plugin stderr capture (Issue #954)

`runPlugins` (`src/pluginRunner.ts`) intercepts `process.stderr.write` while each plugin runs:

- **Capped:** the runner keeps at most `stderrMaxBytes` per plugin (default `DEFAULT_PLUGIN_STDERR_MAX_BYTES` = 8 KiB). It drops the rest, sets `truncated: true`, and appends `…[stderr truncated]`. `totalBytes` always holds the full attempted size.
- **Redacted:** captured text goes through `redactString` (`src/logger.ts`), the same policy the logger uses. Stellar G-/C-/M-addresses, JWTs, PEM keys, and `token=`/`secret=` style assignments are masked. Error messages from plugins that throw are redacted too.
- **Delivered:** each non-empty capture is passed to `options.onPluginStderr({ pluginId, text, totalBytes, truncated })`. When no callback is given, it is re-emitted to the real stderr as `[plugin <id> stderr] <text>`, still capped and redacted. `buildPluginStderrDiagnostics` (`src/diagnostics.ts`) renders captures as a Markdown section.
- **Safe on failure:** the original writer is restored even if a plugin throws. The capture from a throwing plugin is still delivered.

Tests: `__tests__/plugin-runner-stderr.test.ts`.

`__tests__/plugin-id-collisions.test.ts` (Issue #918) covers id validation
(`invalid_id`), the reserved namespace, core-vs-external and
external-vs-external collisions (including case-only differences and a path
listed twice), order-independent error reporting, and that
`registerExternalPlugins` leaves the registry unchanged on a collision:

```bash
npx jest __tests__/plugin-loader.test.ts __tests__/plugin-id-collisions.test.ts
```

## Plugin API versioning policy

Keep these versions independent:

- **Action version** is the Git tag consumers pin (for example, `v2`). A new
  action major signals a breaking change to action inputs, outputs, defaults,
  or behavior.
- **Plugin API version** is a `major.minor.patch` contract version describing
  the host hooks, context, and result types available to a plugin.
- **Plugin package version** is owned by each plugin author and follows that
  package's own compatibility policy.

An action major is not a plugin API version. An action release may add a
backward-compatible plugin API minor without requiring an action major bump.
Removing or changing a plugin API contract incompatibly requires a plugin API
major and, because it changes a supported action surface, an action major.

### Semver rules for the plugin API

- **Patch:** bug fixes and clarifications that do not change accepted inputs,
  outputs, ordering guarantees, or failure behavior.
- **Minor:** additive optional hooks, optional context fields, new capabilities,
  and new non-fatal result metadata. Existing plugins must continue to work.
- **Major:** removal or rename of hooks/fields, changed types or requiredness,
  changed lifecycle ordering, changed error semantics, or tightened validation
  that rejects previously valid plugins.

Never reuse a removed field or hook name for a different meaning. Deprecate it
for at least one plugin API major cycle where practical, emit an actionable
warning, and document the removal in `docs/BREAKING_CHANGES.md`.

### Negotiation

When implemented, each plugin should declare a supported plugin API range,
using a standard semver range such as `^1.2.0`. The loader must compare this
range with the API version exposed by the selected action release before
initializing the plugin. It must fail closed with a stable diagnostic when
there is no compatible version; it must never silently load against an
incompatible major.
