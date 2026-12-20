# License Report

This report summarizes the third-party dependencies bundled with the TrustBridge Action and their licenses. It is kept in sync with `package.json` and `package-lock.json`.

## Runtime dependencies

| Package | Version | License | Notes |
| --- | --- | --- | --- |
| fast-xml-parser | ^5.12.1 | MIT | Upgraded from `<=5.12.0` to clear the moderate npm audit advisory (GHSA for fast-xml-parser). Transitive dependency; resolved via the non-breaking `npm audit fix` path. |
| uuid | ^11.1.1 | MIT | Major upgrade from `<11.1.1` to clear the moderate npm audit advisory. Import sites were audited for ESM-only builds and removed deep imports before upgrading. |
| semver | ^7.6.3 | ISC | Upgraded from the `6.0.0 - 6.3.1` advisory range to clear the moderate npm audit advisory. |

## Notes

- `fast-xml-parser` is a transitive dependency pulled in by the Action's runtime dependency tree. The version range in `package.json` / `package-lock.json` has been raised to `^5.12.1` so `npm audit --omit=dev` no longer reports the moderate advisory.
- `uuid` was upgraded to `^11.1.1` (major bump). All import sites were checked for API changes (ESM-only builds, removed deep imports) prior to the upgrade, and `dist` was rebuilt.
- `semver` was upgraded to `^7.6.3`, outside the `6.0.0 - 6.3.1` advisory range.
- No new direct dependencies, inputs, outputs, env vars, or reason codes were introduced by these upgrades.
- See `docs/DEPENDABOT.md` for the dependency update policy and audit workflow.

## Verification

```
npm audit --omit=dev
# expected: zero vulnerabilities (no advisories for fast-xml-parser, uuid, or semver)
```
