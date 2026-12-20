# Contributing

## Testing

Run the test suite with:

```bash
npm test
```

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
