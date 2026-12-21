# Release Checklist

Use this lightweight checklist before tagging a new action release.

Related docs: [Breaking Changes](BREAKING_CHANGES.md) · [License Report](LICENSE_REPORT.md) · [Maintainer Checklist](MAINTAINER_CHECKLIST.md)

## Verify

- Run the unit test suite (`npm test`).
- Run test coverage and verify comment golden snapshots and Jest coverage gate pass (`npm run test:coverage`).
- Run linting (`npm run lint`).
- Run the build so `dist/` matches `src/` (`npm run build`). CI fails the build if `dist/` drifts from a fresh `npm run build` (see `.github/workflows/ci.yml`), but re-run it locally before tagging to be sure.
  The full dist refresh and verification steps are in [Maintainer Checklist](MAINTAINER_CHECKLIST.md#verify-dist-before-tagging-a-release).
- Confirm `action.yml` inputs and README inputs stay aligned.
- Confirm the release workflow passes for the commit you plan to tag. The release guard accepts only a new full SemVer tag such as `v1.2.3`; major aliases such as `v1` are rejected.
- Keep an eye on XLM fee buffer guidance in the docs if the validation defaults change; the release checklist should point maintainers back to the current remediation copy.
- **License report**: verify the release workflow attached `licenses-report.json` and `licenses-report.md` to the GitHub Release assets. If a new runtime dependency was added since the last release, check its SPDX identifier against the compatibility table in [docs/LICENSE_REPORT.md](LICENSE_REPORT.md) before publishing.

## Node.js runtime (node20 → node24)

The first release containing the `runs.using: node24` change ships as a **minor**
version bump, not a patch.

- [ ] `action.yml` `runs.using`, `package.json` `engines`, the `tsconfig.json` target, and every workflow `node-version` agree (enforced by `__tests__/entry-point-sync.test.ts`).
- [ ] `dist/` was rebuilt on Node 24 and `npm run verify:dist` passes.
- [ ] Release notes say self-hosted runners must be v2.327.1 or later. GHES operators must confirm their runner version before upgrading.

## Breaking changes gate

Before tagging, decide whether the release is a **major** bump (for example `v1.x.y` → `v2.0.0`) and whether any action input was renamed, removed, or had its default changed.

- [ ] If any action input was renamed, removed, or had its default changed, add a checklist entry to [BREAKING_CHANGES.md](BREAKING_CHANGES.md#breaking-action-input-renames) describing the old and new names and the migration path.
- [ ] If this is a **major** bump, add a `BREAKING:` note to the release notes and to [BREAKING_CHANGES.md](BREAKING_CHANGES.md) before tagging. The release workflow posts a CI reminder on major bumps; do not merge the release PR until the reminder is resolved.
- [ ] Confirm `package.json` `version` matches the tag you are about to create (the release guard rejects a tag that disagrees with `package.json`).
- [ ] Confirm the `BREAKING:` note and the `package.json` version agree with the tag's major component.

See [BREAKING_CHANGES.md](BREAKING_CHANGES.md#major-release-breaking-note-gate) for the full process and the CI reminder behavior.

## Verify build provenance

The tag-triggered release workflow publishes signed SLSA provenance attestations for the freshly built `dist/index.js` and `dist/licenses.txt` to GitHub's attestations API. It also generates a SHA-256 checksum manifest (`trustbridge-checksums.txt`) uploaded as a release asset.

### Verifying attestations

Verify the exact bundle from the release tag before moving a major tag:

```bash
TAG=v1.0.1
git clone --depth 1 --branch "$TAG" https://github.com/Stellar-TrustBridge/trustbridge-action.git
cd trustbridge-action

# Verify SLSA provenance for the main bundle
gh attestation verify dist/index.js \
  --repo Stellar-TrustBridge/trustbridge-action \
  --signer-workflow Stellar-TrustBridge/trustbridge-action/.github/workflows/release.yml \
  --source-ref "refs/tags/$TAG"

# Verify SLSA provenance for the license report
gh attestation verify dist/licenses.txt \
  --repo Stellar-TrustBridge/trustbridge-action \
  --signer-workflow Stellar-TrustBridge/trustbridge-action/.github/workflows/release.yml \
  --source-ref "refs/tags/$TAG"
```

### Verifying checksums

Download the checksum manifest from the GitHub Release and verify:

```bash
# Download checksums from the release
gh release download "$TAG" --pattern trustbridge-checksums.txt

# Verify checksums
# Use the appropriate flag for your platform:
#  - Linux: sha256sum -c trustbridge-checksums.txt
#  - macOS: sha256 -c trustbridge-checksums.txt
#  - Windows (PowerShell): Get-Content trustbridge-checksums.txt | ForEach-Object { $_ -match '^([0-9a-f]{64})\s+(.+)$' | Out-Null; (Get-FileHash -Path $Matches[2] -Algorithm SHA256).Hash -eq $Matches[1] }
sha256sum -c trustbridge-checksums.txt
```

Replace `v1.0.1` with the release tag. A successful result proves that:
1. The bundle digest matches a SLSA provenance statement signed by the repository's release workflow for that tag.
2. The checksums in the manifest match the actual files.

If verification fails, do not publish or move the major tag; inspect the release run and rebuild from a clean tag.

## Scheduled re-validation

Before tagging a release that changes inputs consumed by the cron sweep, verify the sweep workflow remains compatible:

- Check that `docs/examples/cron-revalidation.yml` still reflects the current input names and defaults.
- If any input used by the cron example was renamed or removed, update the example workflow and `docs/CRON_REVALIDATION.md` before tagging.
- Confirm the `fail_on_missing: false` and `sticky_comment: true` defaults in the example match the released action's defaults.

See [CRON_REVALIDATION.md](CRON_REVALIDATION.md) for the full guide.

## Tagging

- Choose an unused full SemVer tag such as `v1.0.1`. Do not create major-only or minor-only aliases such as `v1` or `v1.0`.
- Confirm the tag does not already exist locally, on the remote, or as a GitHub Release.
- Create the tag from the reviewed commit on `main`, then push it exactly once.
- Never move, delete, reuse, or force-push a published tag.
- Never force-push `main`.
- Confirm the release workflow passes and attaches the expected assets.
- Include release notes describing behavior or input changes.

See [BREAKING_CHANGES.md](BREAKING_CHANGES.md#immutable-release-tag-contract) for the complete immutable-tag policy and enforcement limitations.

## Rollback

If a release is faulty:

1. Leave the faulty tag unchanged and direct consumers to the last known-good full version or commit SHA.
2. Revert the faulty change on a new branch and merge it through a reviewed PR; do not rewrite `main`.
3. Run lint, tests, and the build so the corrected `dist/` is committed.
4. Publish the correction under the next unused patch tag, for example replace faulty `v1.2.3` with corrective `v1.2.4`.
5. Document which release was superseded and verify the corrective release workflow.

Never delete or retarget the faulty tag. The command-by-command procedure is in [BREAKING_CHANGES.md](BREAKING_CHANGES.md#rollback-recipe).

---

## Major bump communications (Issue #979)

A major version bump (e.g. `v1.x.y` → `v2.0.0`) requires explicit communication steps beyond the standard checklist. Unannounced majors break Wave org workflows that pin a floating `v1`-style ref or rely on input defaults staying stable.

### Pre-release communication

1. **Open a tracking issue** titled `[major] v<N> release tracking` at least one week before tagging. Link it in the PR description and the release notes draft.
2. **Post a migration guide** in `docs/BREAKING_CHANGES.md` under a `## v<N>` heading. At minimum, list every renamed, removed, or behavior-changed input with the old value, the new value, and the one-line fix a consumer must make.
3. **Update all example workflows** under `docs/examples/` and `docs/` that reference the previous major:
   - Replace pinned `@vN-1.x.y` SHAs with the new `@vN.0.0` SHA.
   - If any input was renamed, rename it in every example.
   - Confirm `docs/examples/cron-revalidation.yml`, `docs/examples/reusable-smoke.yml`, and `README.md`'s Quick start block all use the new major's syntax.
4. **Update GHES compatibility notes** in `docs/GHES_COMPATIBILITY.md` if the new major requires a minimum GHES version or disables a feature on GHES.
5. **Post a pinned announcement** in the repository Discussions (or equivalent Wave org communication channel) linking the tracking issue and migration guide.

### CI gate on major bump

The release workflow (`release.yml`) enforces a CI gate for major tags:

- It rejects a tag whose major component does not match `package.json`'s major.
- It requires a `## v<N>` entry in `docs/BREAKING_CHANGES.md` and prints a `::notice::` annotation.
- It does **not** automatically notify Wave org consumers — that notification is a human step in this checklist.

### Consumer migration checklist

Share this block in the tracking issue so Wave org consumers can self-service their upgrades:

```markdown
## Upgrading from vN-1 to vN

- [ ] Replace `uses: Stellar-TrustBridge/trustbridge-action@<old-sha>` with the new SHA from the vN release.
- [ ] Review the renamed/removed inputs table in docs/BREAKING_CHANGES.md#vN.
- [ ] Update any workflow that sets `<renamed_input>` to use `<new_name>` instead.
- [ ] Re-run TrustBridge on a test issue to confirm the new behavior.
- [ ] Remove any workarounds for the previously broken behavior if the major fixes a bug.
```

Replace `N` with the actual major version number and fill in the renamed inputs table from `BREAKING_CHANGES.md`.

### Post-release steps

After the `vN.0.0` tag is published and the release workflow passes:

1. Close the tracking issue and link the GitHub Release.
2. Update the pinned announcement with "released" status.
3. Monitor the Wave org's reusable workflows for failures caused by the new major; a patch (`vN.0.1`) may be needed within the first 48 hours.
4. Leave the `vN-1.x.y` tags intact; do not delete them. Consumers who have not yet migrated rely on the old tag's immutability.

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
