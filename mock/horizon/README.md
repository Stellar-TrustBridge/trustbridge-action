# Horizon Mock

Local Docker Compose setup that emulates Stellar Horizon so the Action can be
exercised against realistic account/trustline responses without touching the
network.

## Requirements

- Docker (Docker Desktop or Docker Engine) with the Compose v2 plugin
  (`docker compose`). The daemon must be running.

## Usage

Start the mock and wait for it to become ready:

```bash
npm run mock:start
```

Run the mock-backed test suite (starts the mock, waits for readiness, runs the
mock tests, then stops the mock — including on failure):

```bash
npm run test:mock
```

Stop the mock manually:

```bash
npm run mock:stop
```

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `MOCK_HORIZON_URL` | `http://localhost:8000/` | Readiness probe URL for the mock. |
| `MOCK_READINESS_TIMEOUT_MS` | `60000` | Max time to wait for readiness before failing. |
| `MOCK_TEST_PATTERN` | `mock` | Jest test pattern used by `test:mock`. |

## Troubleshooting

- **Docker unavailable**: `test:mock` exits non-zero with an actionable message.
  Install Docker and ensure the daemon is running.
- **Readiness timeout**: inspect logs with
  `docker compose -f mock/horizon/docker-compose.yml logs`.
- **Leftover containers**: run `npm run mock:stop`.
