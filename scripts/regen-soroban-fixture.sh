#!/usr/bin/env bash
# scripts/regen-soroban-fixture.sh
#
# Documents how to regenerate __tests__/fixtures/soroban/get_address_simulate_result.json
# from the trustbridge-contract repository.
#
# Run this script to VERIFY the process is still current; edit it when the
# contract ABI changes. The fixture itself is checked in and versioned — you
# only need to run through these steps when the contract changes shape.
#
# ────────────────────────────────────────────────────────────────────────────
# USAGE (inputs are explicit and pinned — no hidden defaults; Issue #1052)
#   scripts/regen-soroban-fixture.sh --network <testnet|futurenet|pubnet> \
#       --contract-id <C-address> [--rpc-url <https URL>] [--allow-pubnet]
#
#   --network       REQUIRED. Selects the pinned RPC URL and network passphrase.
#   --contract-id   REQUIRED. Deployed contract C-address (56 chars, starts with C).
#   --rpc-url       Optional override of the pinned RPC URL (must be https).
#   --allow-pubnet  REQUIRED to use --network pubnet; otherwise refused (exit 3).
#
# EXIT CODES: 0 ok · 2 missing/invalid argument · 3 pubnet refused
# ────────────────────────────────────────────────────────────────────────────
# PREREQUISITES
#   - Stellar Soroban CLI  (https://soroban.stellar.org/docs/getting-started/setup)
#   - Access to a testnet Soroban RPC endpoint  (https://soroban-testnet.stellar.org)
#   - The deployed trustbridge-contract contract ID on testnet
#
# STEP 1 — Identify the deployed contract ID
# ────────────────────────────────────────────────────────────────────────────
# The contract ID is maintained in the trustbridge-contract repo:
#   https://github.com/Stellar-TrustBridge/trustbridge-contract
#
# Check the contract README or deployments/ directory for the testnet contract ID.
# Example (replace with the real value):
#   CONTRACT_ID="CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM"
#
# STEP 2 — Capture a real simulateTransaction response (registered address)
# ────────────────────────────────────────────────────────────────────────────
# Use soroban CLI to simulate the get_address call for a registered username:
#
#   stellar contract invoke \
#     --network testnet \
#     --id "$CONTRACT_ID" \
#     --fn get_address \
#     -- --github_username alice \
#     --simulate-only \
#     --output json \
#     > /tmp/found_raw.json
#
# The JSON-RPC simulateTransaction request body can also be captured with curl:
#
#   curl -s -X POST https://soroban-testnet.stellar.org \
#     -H 'Content-Type: application/json' \
#     -d '{
#       "jsonrpc": "2.0",
#       "id": 1,
#       "method": "simulateTransaction",
#       "params": {
#         "transaction": "<XDR from buildGetAddressXdr(CONTRACT_ID, \"alice\")>"
#       }
#     }' > /tmp/found_raw.json
#
# STEP 3 — Capture a not_found response (unregistered username)
# ────────────────────────────────────────────────────────────────────────────
# Repeat step 2 with a username that is NOT registered (e.g. "not-registered-user-xyz"):
#
#   curl -s -X POST https://soroban-testnet.stellar.org \
#     -H 'Content-Type: application/json' \
#     -d '{
#       "jsonrpc": "2.0",
#       "id": 3,
#       "method": "simulateTransaction",
#       "params": {
#         "transaction": "<XDR for not-registered-user-xyz>"
#       }
#     }' > /tmp/not_found_raw.json
#
# STEP 4 — Assemble the fixture file
# ────────────────────────────────────────────────────────────────────────────
# Merge the captured responses into the fixture format:
#   __tests__/fixtures/soroban/get_address_simulate_result.json
#
# Key things to preserve:
#   1. Bump _fixture_version (semver) when the ABI or fixture shape changes.
#   2. Redact any real contributor G-addresses — use the canonical test address
#      GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF in "found".
#   3. Keep null_retval, missing_retval, and missing_result scenarios as
#      hand-crafted defensive cases (they don't come from live RPC calls).
#   4. Keep invalid_address_in_retval as a hand-crafted rejection test case.
#
# STEP 5 — Update the version field
# ────────────────────────────────────────────────────────────────────────────
# Edit the fixture and bump _fixture_version:
#   "1.0.0" -> "1.1.0"  (minor: new field or scenario added)
#   "1.0.0" -> "2.0.0"  (major: breaking ABI change in contract)
#
# STEP 6 — Verify
# ────────────────────────────────────────────────────────────────────────────
# Run the soroban compatibility tests locally:
#
#   npm test -- --testPathPattern 'soroban' --no-coverage
#
# All tests must pass before committing the updated fixture.
#
# ────────────────────────────────────────────────────────────────────────────
# FIXTURE VERSION HISTORY
#   1.0.0  Initial fixture — matches get_address(Symbol) -> Option<Address>
#          ABI in trustbridge-contract v0.1.x
# ────────────────────────────────────────────────────────────────────────────

set -euo pipefail

usage() {
  echo "usage: $0 --network <testnet|futurenet|pubnet> --contract-id <C-address> [--rpc-url <https URL>] [--allow-pubnet]" >&2
}
fail() { # fail <exit-code> <message>
  echo "error: $2" >&2
  usage
  exit "$1"
}

NETWORK=""
CONTRACT_ID=""
RPC_URL=""
ALLOW_PUBNET=0

while [ $# -gt 0 ]; do
  case "$1" in
    --network)      [ $# -ge 2 ] || fail 2 "--network requires a value"; NETWORK="$2"; shift 2 ;;
    --contract-id)  [ $# -ge 2 ] || fail 2 "--contract-id requires a value"; CONTRACT_ID="$2"; shift 2 ;;
    --rpc-url)      [ $# -ge 2 ] || fail 2 "--rpc-url requires a value"; RPC_URL="$2"; shift 2 ;;
    --allow-pubnet) ALLOW_PUBNET=1; shift ;;
    -h|--help)      usage; exit 0 ;;
    *)              fail 2 "unknown argument: $1" ;;
  esac
done

[ -n "$NETWORK" ] || fail 2 "--network is required (testnet, futurenet or pubnet)"
[ -n "$CONTRACT_ID" ] || fail 2 "--contract-id is required"

case "$NETWORK" in
  testnet)   DEFAULT_RPC="https://soroban-testnet.stellar.org";   PASSPHRASE="Test SDF Network ; September 2015" ;;
  futurenet) DEFAULT_RPC="https://rpc-futurenet.stellar.org";     PASSPHRASE="Test SDF Future Network ; October 2022" ;;
  pubnet)    DEFAULT_RPC="https://mainnet.sorobanrpc.com";        PASSPHRASE="Public Global Stellar Network ; September 2015" ;;
  *)         fail 2 "unknown --network '$NETWORK' (expected testnet, futurenet or pubnet)" ;;
esac

if [ "$NETWORK" = "pubnet" ] && [ "$ALLOW_PUBNET" -ne 1 ]; then
  echo "error: refusing to regenerate fixtures against pubnet without --allow-pubnet." >&2
  echo "       Fixtures captured from the wrong network silently change the asserted contract shape." >&2
  exit 3
fi

if ! printf '%s' "$CONTRACT_ID" | grep -Eq '^C[A-Z2-7]{55}$'; then
  fail 2 "--contract-id must be a Soroban C-address (56 chars, A-Z2-7, starting with C)"
fi

RPC_URL="${RPC_URL:-$DEFAULT_RPC}"
case "$RPC_URL" in
  https://*) ;;
  *) fail 2 "--rpc-url must start with https://" ;;
esac

echo "Regenerating Soroban fixtures with PINNED inputs:"
echo "  network:     $NETWORK"
echo "  passphrase:  $PASSPHRASE"
echo "  rpc url:     $RPC_URL"
echo "  contract id: $CONTRACT_ID"
echo ""
echo "Follow STEP 2-6 in the comments above (docs/SOROBAN_CONTRACT_FIXTURES.md has the full"
echo "procedure), substituting the values printed here, then review the fixture diff:"
echo "  git diff -- __tests__/fixtures/soroban/"
echo ""
echo "Verify the fixtures still pass:"
echo "  npm test -- --testPathPattern 'soroban' --no-coverage"
