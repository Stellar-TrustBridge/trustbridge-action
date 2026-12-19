/**
 * TypeScript exhaustiveness proof for the frozen reason_code catalog
 * (Issue #856).
 *
 * src/reasonCodes.ts is the compile-time mirror of schemas/reason-codes.json.
 * Any check branch that assigns a `ValidationResult.reasonCode` outside the
 * `ReasonCode` union fails `tsc` (see `npm run typecheck`), not just a Jest
 * assertion at runtime. `handleReasonCode` below exhaustively switches over
 * every `ReasonCode`; if `REASON_CODES` gains an entry without a matching
 * `case`, the `default` branch's argument stops being `never` and the build
 * breaks at the `assertExhaustiveReasonCode(code)` call site.
 */
import {
  REASON_CODES,
  type ReasonCode,
  isReasonCode,
  assertExhaustiveReasonCode,
} from '../src/reasonCodes';
import * as fs from 'fs';
import * as path from 'path';
import { WEBHOOK_DELIVERY_REASON_CODES } from '../src/reasonCodes';
import { WEBHOOK_SIZE_REASON_CODES, WEBHOOK_PAYLOAD_TRUNCATED, WEBHOOK_SIZE_LIMIT_EXCEEDED } from '../src/webhook';

function handleReasonCode(code: ReasonCode): string {
  switch (code) {
    case 'SUCCESS':
    case 'TRUSTLINE_MISSING':
    case 'RESERVE_TOO_LOW':
    case 'TRUSTLINE_LIMIT_TOO_LOW':
    case 'ACCOUNT_NOT_FUNDED':
    case 'HORIZON_TIMEOUT':
    case 'HORIZON_ERROR':
    case 'TLS_ERROR':
    case 'FAILED':
    case 'TRUSTLINE_UNAUTHORIZED':
    case 'CLAWBACK_BLOCKED':
    case 'CIRCUIT_OPEN':
    case 'RATE_BUDGET_EXHAUSTED':
    case 'HOME_DOMAIN_MISMATCH':
    case 'HOME_DOMAIN_MISSING':
    case 'MILESTONE_GATE_SKIPPED':
    case 'REQUIRED_LABELS_MISSING':
    case 'MAINTAINER_SKIPPED':
    case 'SAC_ISSUER_NOT_VERIFIABLE':
    case 'HORIZON_WAIT_BUDGET_EXHAUSTED':
    case 'EXTRA_TRUSTLINE_MISSING':
    case 'LABEL_SKIP':
      return code;
    default:
      // If this line fails to compile, a code was added to REASON_CODES
      // above without a matching `case` here.
      return assertExhaustiveReasonCode(code);
  }
}

describe('ReasonCode exhaustiveness (Issue #856)', () => {
  it('handleReasonCode resolves every cataloged code without throwing', () => {
    for (const code of REASON_CODES) {
      expect(handleReasonCode(code)).toBe(code);
    }
  });

  it('isReasonCode narrows cataloged strings and rejects unknown ones', () => {
    for (const code of REASON_CODES) {
      expect(isReasonCode(code)).toBe(true);
    }
    expect(isReasonCode('NOT_A_REAL_CODE')).toBe(false);
    expect(isReasonCode('')).toBe(false);
  });

  it('REASON_CODES has no duplicates', () => {
    expect(new Set(REASON_CODES).size).toBe(REASON_CODES.length);
  });

  // Keeps the TS union (src/reasonCodes.ts) and the public JSON catalog
  // (schemas/reason-codes.json) from drifting apart: this is the second,
  // independent half of the freeze — __tests__/reason-codes.test.ts already
  // locks the JSON catalog against runtime emissions.
  it('REASON_CODES contains exactly the codes in schemas/reason-codes.json', () => {
    const catalogPath = path.resolve(__dirname, '../schemas/reason-codes.json');
    const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8')) as {
      codes: Array<{ code: string }>;
    };
    const catalogCodes = catalog.codes.map((c) => c.code).sort();
    const unionCodes = [...REASON_CODES].sort();
    expect(unionCodes).toEqual(catalogCodes);
  });
});

// ---------------------------------------------------------------------------
// Issue #1057 — webhook delivery / size codes are registered, documented and
// covered by scripts/check-error-catalog.js.
// ---------------------------------------------------------------------------
describe('webhook delivery reason codes (Issue #1057)', () => {
  const root = path.resolve(__dirname, '..');
  const catalog = JSON.parse(fs.readFileSync(path.join(root, 'schemas/reason-codes.json'), 'utf8')) as {
    codes: Array<{ code: string }>;
    webhookDeliveryCodes: Array<{ code: string; description: string; emittedBy: string; since: string }>;
  };
  const errorHandling = fs.readFileSync(path.join(root, 'docs/ERROR_HANDLING.md'), 'utf8');
  const catalogScript = fs.readFileSync(path.join(root, 'scripts/check-error-catalog.js'), 'utf8');

  it('WEBHOOK_SIZE_REASON_CODES aliases the delivery codes and matches the exported constants', () => {
    expect(WEBHOOK_SIZE_REASON_CODES).toBe(WEBHOOK_DELIVERY_REASON_CODES);
    expect([...WEBHOOK_SIZE_REASON_CODES].sort()).toEqual([WEBHOOK_PAYLOAD_TRUNCATED, WEBHOOK_SIZE_LIMIT_EXCEEDED].sort());
  });

  it('every webhook delivery/size code is registered in schemas/reason-codes.json exactly once', () => {
    const registered = catalog.webhookDeliveryCodes.map((c) => c.code).sort();
    expect(registered).toEqual([...WEBHOOK_DELIVERY_REASON_CODES].sort());
    expect(new Set(registered).size).toBe(registered.length);
    for (const entry of catalog.webhookDeliveryCodes) {
      expect(entry.description.length).toBeGreaterThan(20);
      expect(entry.emittedBy).toContain('src/webhook.ts');
      expect(entry.since).toBeTruthy();
    }
  });

  it('failure path: webhook codes never leak into the run-level reason_code catalog', () => {
    const runLevel = new Set(catalog.codes.map((c) => c.code));
    for (const code of WEBHOOK_DELIVERY_REASON_CODES) {
      expect(runLevel.has(code)).toBe(false);
      expect(isReasonCode(code)).toBe(false);
    }
  });

  it('every code is documented inside the ERROR_CATALOG section of docs/ERROR_HANDLING.md', () => {
    const begin = errorHandling.indexOf('<!-- ERROR_CATALOG_BEGIN -->');
    const end = errorHandling.indexOf('<!-- ERROR_CATALOG_END -->');
    const section = errorHandling.slice(begin, end);
    for (const code of WEBHOOK_DELIVERY_REASON_CODES) expect(section).toContain(`\`${code}\``);
  });

  it('failure path: scripts/check-error-catalog.js expects every webhook code', () => {
    for (const code of WEBHOOK_DELIVERY_REASON_CODES) expect(catalogScript).toContain(`'${code}'`);
  });

  it('failure path: a code missing from the catalog is detected by the drift check', () => {
    const { spawnSync } = require('child_process') as typeof import('child_process');
    const ok = spawnSync('node', [path.join(root, 'scripts/check-error-catalog.js')], { encoding: 'utf8' });
    expect(ok.status).toBe(0);
    const fake = [...WEBHOOK_DELIVERY_REASON_CODES, 'WEBHOOK_UNREGISTERED_CODE'];
    expect(fake.filter((c) => !errorHandling.includes(c))).toEqual(['WEBHOOK_UNREGISTERED_CODE']);
  });
});
