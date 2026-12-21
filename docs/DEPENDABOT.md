# Dependabot & Release/CI Compatibility Policy

This document describes how Dependabot (and similar automated dependency update PRs) interact with **trustbridge-action** versioning, committed `dist/` bundles, and CI workflows.

---

## Overview & Why This Matters

As a GitHub JavaScript Action, `trustbridge-action` commits its compiled distribution bundle (`dist/index.js`) to the repository so consumers can reference the action without needing to run `npm build` at execution time.

When Dependabot opens a pull request to update dependencies (e.g. bumping `@actions/core` or `node-fetch` in `package.json` and `package-lock.json`), it only updates the lockfile — **it does not rebuild `dist/`**. Merging a Dependabot PR without rebuilding `dist/` results in a stale bundle that does not contain the updated dependencies or security fixes.

---

## File Maintenance Boundaries

Dependabot is configured to update NPM dependencies. Maintainers should enforce the following boundaries:

| File / Path | Dependabot Permitted | Maintainer Action Required |
|---|---|---|
| `package.json` | ✅ Yes | Review changes |
| `package-lock.json` | ✅ Yes | Review lockfile changes |
| `dist/index.js` | ❌ No (Dependabot will not modify `dist/`) | **Rebuild required** via `npm run build` |
| `action.yml` | ❌ No | Update manually if action specs change |

---

## Update grouping (matches `.github/dependabot.yml`)

| Ecosystem | Schedule | PR limit | Commit prefix | Labels | Groups |
|---|---|---|---|---|---|
| `npm` | weekly, Monday 06:00 UTC | 10 | `chore(deps)` | `dependencies`, `javascript` | `actions-patches`: `@actions/*` **patch** updates only |
| `github-actions` | weekly, Monday 06:00 UTC | 5 | `chore(ci)` | `dependencies`, `github-actions` | none (one PR per action) |

- Only `@actions/*` patch bumps are grouped (`actions-patches`). Minor and major
  `@actions/*` bumps, and every other npm package, arrive as individual PRs so
  security updates are not buried in a large grouped PR.
- Grouped `actions-patches` PRs still change runtime code and **require a `dist/` rebuild**.
- `github-actions` PRs only move SHA pins and need no rebuild; see
  [GitHub Actions SHA Pinning](#github-actions-sha-pinning) below.

`__tests__/dependabot-docs.test.ts` fails if this table drifts from `.github/dependabot.yml`.

---

## Maintainer Checklist for Dependabot PRs

When reviewing and merging Dependabot PRs affecting runtime dependencies, maintainers must follow this checklist:

1. **Verify lockfile changes**: Ensure `package-lock.json` changes match `package.json`.
2. **Rebuild `dist/`**: Checkout the Dependabot branch locally, run `npm run build`, commit `dist/index.js`, and push.
3. **Verify CI**: Ensure the `CI` workflow (`.github/workflows/ci.yml`) passes.
4. **Merge PR**: Once `dist/` matches the updated dependencies and CI passes, merge the PR.

---

## Recommended Workflow Patterns

- Rebuild locally with `npm run build` and commit `dist/` on Dependabot branches before merge.
- Optional auto-build pattern: Maintainers may add a branch-protection trigger or GitHub Action that runs `npm run build` on `dependabot/*` branches and pushes the updated `dist/` back to the pull request before merging.

## Security Audit Remediation (transitive dependencies)

`npm audit --omit=dev` is run against `main` as part of the release gate. When a
high-severity advisory is reported for a **transitive** dependency (for example
`@fastify/busboy <=3.2.1`, pulled in through the HTTP client stack), the
suggested `npm audit fix` requires `--force` because the fix is a breaking
upgrade of the parent package.

Maintainers must remediate transitive advisories as follows:

1. **Identify the parent package**: run `npm ls <vulnerable-package>` (e.g.
   `npm ls @fastify/busboy`) to find which direct dependency pulls it in.
2. **Upgrade the parent**: bump the parent package in `package.json` to a
   version whose dependency range resolves to a fixed release of the
   vulnerable package, then regenerate `package-lock.json`.
3. **Verify the audit is clean**: `npm audit --omit=dev` must report no
   high/critical advisories for the affected package.
4. **Rebuild `dist/`**: run `npm run build` and commit `dist/index.js` so the
   shipped bundle contains the fixed dependency.
5. **Run the full test suite**: `npm test` must pass; record any behaviour
   changes in the PR description.
6. **Update the license report**: if the dependency tree changed, regenerate
   `docs/LICENSE_REPORT.md` so it stays aligned with `package-lock.json`.

Do not merge a `--force` audit fix without the parent upgrade, the `dist/`
rebuild, and a passing test run — a forced lockfile change without a rebuilt
bundle leaves the vulnerable code in the shipped Action.

### Moderate advisories (e.g. `fast-xml-parser <=5.12.0`)

Moderate advisories are handled with the same discipline as high-severity ones,
but the non-breaking `npm audit fix` path is preferred when it is sufficient:

1. **Identify the parent package**: run `npm ls fast-xml-parser` to find which
   direct dependency pulls it in.
2. **Apply the non-breaking fix**: run `npm audit fix` (without `--force`) and
   confirm `package-lock.json` resolves `fast-xml-parser` to a fixed release.
   Only escalate to a parent upgrade (as above) if the non-breaking path cannot
   clear the advisory.
3. **Verify the audit is clean**: `npm audit --omit=dev` must no longer report
   the `fast-xml-parser` advisory.
4. **Rebuild `dist/`**: run `npm run build` and commit `dist/index.js` so the
   shipped bundle contains the fixed parser.
5. **Run the full test suite**: `npm test` must pass, including the XML parser
   tests covering malformed and oversized input.
6. **Update the license report**: if the dependency tree changed, regenerate
   `docs/LICENSE_REPORT.md` so it stays aligned with `package-lock.json`.

### Major-version advisories (e.g. `uuid <11.1.1`, `semver 6.0.0 - 6.3.1`)

Some moderate advisories can only be cleared by a **major** upgrade of a direct
dependency. `uuid` is the canonical example: the fixed release (`>=11.1.1`) is
ESM-only and drops deep imports, so the upgrade is not a drop-in lockfile
change.

Maintainers must remediate major-version advisories as follows:

1. **Inventory every import site**: run `grep -rn "from 'uuid'\|require('uuid')" src/`
   (and the equivalent for `semver`) to list every call site before bumping.
2. **Check for API changes**: confirm the new major does not remove deep
   imports, change the default export shape, or require ESM-only loading that
   the Action runtime cannot satisfy. Update call sites in the same PR if it
   does.
3. **Bump the direct dependency**: update `package.json` to a version outside
   the advisory range (e.g. `uuid >=11.1.1`, `semver >=7.5.4`) and regenerate
   `package-lock.json`.
4. **Verify the audit is clean**: `npm audit --omit=dev` must report zero
   vulnerabilities for the affected packages.
5. **Rebuild `dist/`**: run `npm run build` and commit `dist/index.js` so the
   shipped bundle contains the upgraded dependency.
6. **Run the full test suite**: `npm test` must pass, including tests for the
   happy path and at least two failure paths of the upgraded dependency.
7. **Update the license report**: regenerate `docs/LICENSE_REPORT.md` so it
   stays aligned with `package-lock.json`.

Do not merge a major-version bump without the import-site inventory, the
`dist/` rebuild, and a passing test run — an ESM-only or deep-import-breaking
upgrade that is not reflected in `dist/` will fail at Action runtime.

## GitHub Actions SHA Pinning

All third-party GitHub Actions used in `.github/workflows/` and
`docs/examples/` must be pinned to a full commit SHA, not a mutable tag such as
`@v4` or a branch such as `@main`. A full SHA fixes the exact code that runs and
keeps the workflow auditable if an upstream tag is moved or compromised.

Dependabot can still identify the tag associated with a pinned commit and open
an update PR. Keep the `github-actions` update entry in `.github/dependabot.yml`
enabled so those pins remain current.

The `workflow-security` workflow runs `actionlint` and `zizmor`, including the
`unpinned-uses` check, automatically on every pull request that touches
`.github/workflows/**` or `docs/examples/**`, and on pushes to `main` for the
same paths. It can also be run manually via `workflow_dispatch`. Before
merging an example, check every `uses:` line, including checkout, setup, upload,
download, script, and TrustBridge references.

If an action genuinely cannot be pinned to a SHA, document the exception next
to that `uses:` line and add a narrow, reasoned suppression in `.github/zizmor.yml`.
Never disable `unpinned-uses` for the repository as a whole.
