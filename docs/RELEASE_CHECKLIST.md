# Release Checklist

Use this checklist before tagging a release of the TrustBridge Action.

## Build and dist verification

- [ ] Rebuild the bundle on Linux with `npm run build`.
- [ ] Regenerate the dist manifest with `npm run generate:dist-manifest` (or the equivalent script) **every time** `dist/index.js` changes. The manifest must be regenerated with every `dist` change — never commit a `dist/index.js` update without an updated `dist/dist-manifest.json`.
- [ ] Confirm `npm run verify:dist` passes on a clean checkout of the release commit. The SHA-256 recorded in `dist/dist-manifest.json` must match the committed `dist/index.js`.
- [ ] Review the `dist/index.js` diff to confirm it only reflects merged `src/` changes (no unrelated or generated noise).

## Tests and checks

- [ ] Run the full test suite (`npm test`) and confirm it passes.
- [ ] Run typecheck/lint/fmt targets for touched paths.
- [ ] Confirm no secrets, tokens, or unmasked sensitive addresses are present in the diff.

## Docs and release notes

- [ ] Update `README.md` / `docs/` for any new inputs, outputs, env vars, reason codes, or ABI surfaces.
- [ ] Ensure docs, schemas, and README stay aligned with the change.
- [ ] Include reproducible test commands and sample output in the PR description.
- [ ] Add a short Wave operator risk note to the PR.

## Tagging

- [ ] PR includes `Closes #<issue_number>`.
- [ ] Tag the release only after `verify:dist` passes on the tagged commit.
