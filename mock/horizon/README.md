# Mock Horizon

Local stub server used by tests to emulate Horizon responses without contacting a real Horizon instance.

## Usage

Tests spin up a local HTTP server (see `__tests__/horizon-check.test.ts`) and point `HORIZON_URL` at it. No network access is required.

## Covered scenarios

- Healthy Horizon response (200 JSON with matching `network_passphrase`)
- 5xx error responses
- Timeout (server never responds)
- Non-JSON response body
- Wrong network passphrase

## Notes

- Tests are local-only; do not add or change CI workflows for these.
- Keep `scripts/horizon-check.js`, `src/horizon.ts`, and this README consistent when behavior changes.
