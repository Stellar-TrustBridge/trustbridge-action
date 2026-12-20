# License Report

This report summarizes the third-party dependencies bundled with the TrustBridge Action and their licenses. It is kept in sync with `package.json` and `package-lock.json`.

## Runtime dependencies

| Package | Version | License | Notes |
| --- | --- | --- | --- |
| fast-xml-parser | ^5.12.1 | MIT | Upgraded from `<=5.12.0` to clear the moderate npm audit advisory (GHSA for fast-xml-parser). Transitive dependency; resolved via the non-breaking `npm audit fix` path. |

## Notes

- `fast-xml-parser` is a transitive dependency pulled in by the Action's runtime dependency tree. The version range in `package.json` / `package-lock.json` has been raised to `^5.12.1` so `npm audit --omit=dev` no longer reports the moderate advisory.
- No new direct dependencies, inputs, outputs, env vars, or reason codes were introduced by this upgrade.
- See `docs/DEPENDABOT.md` for the dependency update policy and audit workflow.

## Verification

```
npm audit --omit=dev
# expected: no moderate advisory for fast-xml-parser
```
