# TrustBridge Action Docs

Documentation index for `trustbridge-action`, organized by audience.

## Users

Guides for workflow authors and operators running TrustBridge validation on issues and pull requests.

| Doc | Description |
|-----|-------------|
| [USAGE.md](./USAGE.md) | Using the action in workflows |
| [FAQ.md](./FAQ.md) | Common questions and operational playbooks |
| [TROUBLESHOOTING.md](./TROUBLESHOOTING.md) | Debugging failures and diagnostics |
| [COMMENT_GUIDE.md](./COMMENT_GUIDE.md) | PR / issue comment format |
| [INPUT_VALIDATION.md](./INPUT_VALIDATION.md) | Input validation rules |
| [ERROR_HANDLING.md](./ERROR_HANDLING.md) | Error catalog and handling |
| [CRON_REVALIDATION.md](./CRON_REVALIDATION.md) | Scheduled wallet revalidation |
| [DECIMAL_PRECISION.md](./DECIMAL_PRECISION.md) | Asset decimal precision and balance parsing |
| [examples/](./examples/) | Workflow and plugin examples |

## Integrators

References for platform teams wiring composite gates, schemas, plugins, enterprise runners, or local test harnesses.

| Doc | Description |
|-----|-------------|
| [SCHEMA.md](./SCHEMA.md) | Input JSON Schema and `.trustbridge.yml` validation |
| [LABEL_GATE_DESIGN.md](./LABEL_GATE_DESIGN.md) | Label gate composite action |
| [PLUGIN_ARCHITECTURE.md](./PLUGIN_ARCHITECTURE.md) | Custom validation plugin API |
| [GHES_COMPATIBILITY.md](./GHES_COMPATIBILITY.md) | GitHub Enterprise Server compatibility matrix |
| [SEP0001_HOME_DOMAIN.md](./SEP0001_HOME_DOMAIN.md) | Home domain / SEP-0001 alignment check |
| [SOROBAN_CONTRACT_FIXTURES.md](./SOROBAN_CONTRACT_FIXTURES.md) | Canonical Soroban C-address and SAC test fixtures |
| [typescript-snippets.md](./typescript-snippets.md) | TypeScript integration and mocked Horizon snippets |
| [javascript-snippets.md](./javascript-snippets.md) | JavaScript integration and mocked Horizon snippets |

## Maintainers

Internal architecture, release checklists, dependency pinning, and supply-chain security references.

| Doc | Description |
|-----|-------------|
| [ARCHITECTURE.md](./ARCHITECTURE.md) | Internal design and module boundaries |
| [STRUCTURE.md](./STRUCTURE.md) | Repository source layout |
| [BREAKING_CHANGES.md](./BREAKING_CHANGES.md) | Breaking change and versioning policy |
| [RELEASE_CHECKLIST.md](./RELEASE_CHECKLIST.md) | Release verification steps |
| [MAINTAINER_CHECKLIST.md](./MAINTAINER_CHECKLIST.md) | Maintainer review checklist |
| [DEPENDABOT.md](./DEPENDABOT.md) | Dependabot grouping and CI compatibility policy |
| [DEPENDABOT-addition.md](./DEPENDABOT-addition.md) | Supplemental SHA-pinning enforcement notes |
| [SECURITY_POLINRIDER.md](./SECURITY_POLINRIDER.md) | Read-only PolinRider supply-chain malware protection |
| [LICENSE_REPORT.md](./LICENSE_REPORT.md) | Third-party dependency licenses |

> Note: `docs/contract_readiness_checks.md` is not part of this repository; see [MAINTAINER_CHECKLIST.md](./MAINTAINER_CHECKLIST.md) for the current release verification steps.
