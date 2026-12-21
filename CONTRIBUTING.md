# Contributing to TrustBridge Action

Thank you for helping improve **trustbridge-action**! This guide covers local setup, coding standards, and the pull request process.

Related docs: [README](README.md) · [Structure](docs/STRUCTURE.md) · [Architecture](docs/ARCHITECTURE.md)

---

## Code of conduct

Be respectful and constructive. We follow standard open-source community norms: welcome newcomers, assume good intent, and focus feedback on the work.

---

## Ways to contribute

- **Bug reports** — Horizon edge cases, comment formatting, GitHub API quirks
- **Features** — multi-asset checks, PR comments, improved address extraction examples
- **Documentation** — clearer remediation text, translations, workflow recipes
- **Tests** — expand coverage for `horizon.ts` with mocked fetch

---

## Local development

### Requirements

- Node.js **20+**
- npm **9+**

### Setup

```bash
git clone https://github.com/Stellar-TrustBridge/trustbridge-action.git
cd trustbridge-action
npm ci
```

### Commands

| Command | Purpose |
|---------|---------|
| `npm test` | Run Jest unit tests |
| `npm run test:coverage` | Coverage report in `coverage/` |
| `npm run lint` | ESLint on `src/` and `__tests__/` |
| `npm run typecheck` | TypeScript type-check without emitting files |
| `npm run build` | Compile TypeScript to `dist/` |

All commands must pass before opening a PR. CI runs the same pipeline (see `.github/workflows/ci.yml`).

> **Strict CI gate:** The `check` job in CI runs `npm run typecheck` and `npm test` without `|| true` fallbacks. Any TypeScript error or failing Jest test will block merges. Ensure both commands succeed locally before pushing.

---

### Previewing comment copy offline

```bash
npm run preview:comment -- fixtures/account-funded.json            # print to stdout
npm run preview:comment -- fixtures/account-low-balance.json out.md # write to a file
```

Renders the sticky comment from a recorded account fixture in `fixtures/` with **no network access** (any `fetch` call throws). `INPUT_ASSET_CODE`, `INPUT_ASSET_ISSUER`, `INPUT_MIN_XLM_RESERVE` and `INPUT_HORIZON_URL` override the defaults. It exits `1` with a message for a missing fixture, invalid JSON, or a fixture that is not a JSON object.

## Project conventions

### TypeScript

- Strict mode enabled (`tsconfig.json`)
- Prefer pure functions in `checks.ts` — no I/O
- HTTP and GitHub API code stay in `horizon.ts` and `comment.ts`
- Use explicit types for Horizon responses

### Module boundaries

```
index.ts     → orchestration only
horizon.ts   → Horizon HTTP + types
checks.ts    → validation (unit tested)
comment.ts   → Markdown + Octokit
```

Do not import `@actions/github` outside `comment.ts` / `index.ts`.

### Testing

- Add tests in `__tests__/` for validation logic changes
- Mock external HTTP; avoid live Horizon calls in CI
- Name tests after behavior: `fails when XLM balance is below minimum reserve`

### Comments and docs

- Update [README.md](README.md) for user-facing input/output changes
- Update [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for design changes
- Update [docs/ERROR_HANDLING.md](docs/ERROR_HANDLING.md) for new failure modes
- Cross-link new docs from README “Documentation index”

---

## Debug logging and address redaction

When troubleshooting in a fork or a throwaway repo, you may temporarily raise the Actions log verbosity (`ACTIONS_STEP_DEBUG`). Before doing so, understand what `src/logger.ts` masks:

- **Redacted in `core.info` / `core.debug` output:** Stellar `G…` account addresses, `C…` contract addresses, and `M…` muxed addresses (matched by `STELLAR_ADDRESS_REGEX` and `MUXED_ADDRESS_REGEX`).
- **Not redacted:** PR comment bodies and webhook payloads may still contain full addresses by design — see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md).

Do **not** disable or bypass redaction in production workflows. If you need to inspect a real address, reproduce with a test fixture instead of live logs. The behavioral contract lives in `__tests__/logger.test.ts` — run `npm test -- logger` after touching redaction helpers.

---

## Pull request process

1. **Fork** the repository and create a feature branch from `main`
2. **Implement** your change with tests where applicable
3. **Run** `npm run lint && npm test && npm run build`
4. **Open a PR** with:
   - Clear title (e.g. `fix: retry Horizon 504 with longer backoff`)
   - Summary of what and why
   - Test plan checklist
   - Links to related issues

### Workflow linting (actionlint)

`.github/workflows/workflow-security.yml` runs `actionlint` (pinned by SHA) over
`.github/workflows/*.yml` **and** `docs/examples/*.yml` with `.actionlint.yaml`. Reproduce locally:

```bash
docker run --rm -v "$PWD":/repo -w /repo rhysd/actionlint:1.7.12 \
  -config-file .actionlint.yaml .github/workflows/*.yml docs/examples/*.yml
```

Fix findings where possible; if a finding is a genuine false positive, add a narrowly scoped,
justified entry under `paths:` in `.actionlint.yaml` (never a blanket global ignore).

### PR checklist

- [ ] Tests pass locally (`npm test`)
- [ ] Lint passes (`npm run lint`)
- [ ] Build succeeds (`npm run build`)
- [ ] `dist/` updated if runtime code changed (commit compiled output for releases)
- [ ] README / docs updated if behavior or inputs changed
- [ ] No secrets or real contributor addresses in commits

---

## Commit messages

Use concise, imperative subjects:

```
feat: add testnet defaults example workflow
fix: honor Retry-After on Horizon 429
docs: clarify fail_on_missing in USAGE guide
test: cover zero-trustline account path
```

---

## Releasing (maintainers)

1. Merge to `main` with passing CI
2. Tag semver (`v1.0.1`)
3. Create GitHub Release with changelog
4. Consumers pin `@v1` or specific patch tag

**Build note:** `npm run build` runs TypeScript checking and `@vercel/ncc` to bundle `dist/index.js`. Commit `dist/` when releasing.

---

## Security

- **Do not** commit API keys, tokens, or `.env` files
- Report security issues privately to repository maintainers before public disclosure

---

## Questions

Open a [GitHub Discussion](https://github.com/Stellar-TrustBridge/trustbridge-action/discussions) or issue if setup steps are unclear — improvements to this doc are welcome too.

---

[← Back to README](README.md)

### Testing against a mocked Horizon locally (Issue #789)

For fast local loops, unit-test Horizon code against the recorded fixtures in `fixtures/` with the helpers in `docs/examples/mocked-horizon.ts` (`createMockHorizon`, `loadAccountFixture`, `fetchMockedAccount`). Copy-paste snippets: [docs/typescript-snippets.md](docs/typescript-snippets.md#local-mocked-horizon-runs) / [docs/javascript-snippets.md](docs/javascript-snippets.md#local-mocked-horizon-runs).

```bash
npx jest __tests__/typescript-snippets-mocked-horizon.test.ts
```

### License report

If you change `package-lock.json`, run `npm run license:report` and commit the updated `docs/LICENSE_REPORT.md` — CI runs `npm run license:report:check` and fails on drift (Issue #791).

# Contributing

## Local mutation testing

Stryker is configured by default to mutate `src/validation.ts`. To run mutation testing locally against `src/checks.ts` or `src/inputs.ts` without changing the default config, use the `STRYKER_MUTATE` override:

```bash
STRYKER_MUTATE=src/checks.ts npx stryker run
STRYKER_MUTATE=src/inputs.ts npx stryker run
```

Or run the npm scripts:

```bash
npm run mutate:checks
npm run mutate:inputs
```

Sample output:

```text
All files | 100.00 | 100.00 | 100.00 | 100.00 |
```

Mutation testing is local-only; do not add or modify CI workflows for it.

### Network guard

Tests run with a Jest network guard (Issue #1165) that fails any test making a
real network or DNS call (`fetch`, `http(s).request`, `dns.lookup`). This keeps
the suite fast, deterministic, and prevents leaking data from contributor
machines.

- Mock the dependency (e.g. inject a `dnsLookup` or stub `fetch`) in your test.
- If a test genuinely needs a local server, opt in explicitly inside the test:

  ```ts
  import { allowRealNetwork } from './setup/network-guard';

  allowRealNetwork('needs a local HTTP server on 127.0.0.1');
  ```

  The opt-in is scoped to the current test and reset automatically after each
  test. Setting `ALLOW_REAL_NETWORK=1` disables the guard for a whole run (use
  sparingly, e.g. for local debugging).
