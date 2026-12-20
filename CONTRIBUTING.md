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
