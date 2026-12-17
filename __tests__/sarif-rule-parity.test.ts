/**
 * Issue #1027 — buildSarifRules / reasonCodeToRuleId parity with
 * schemas/reason-codes.json.
 */
import * as fs from 'fs';
import * as path from 'path';
import { buildSarifRules, reasonCodeToRuleId, GENERIC_RULE_ID } from '../src/sarif';

interface CatalogEntry {
  code: string;
  valid: boolean;
}

const catalog: CatalogEntry[] = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'schemas', 'reason-codes.json'), 'utf8'),
).codes;
const ruleIds = new Set(buildSarifRules().map((rule) => rule.id));
const failingCodes = catalog.filter((entry) => !entry.valid).map((entry) => entry.code);

describe('buildSarifRules', () => {
  it('declares unique rule ids, including the generic fallback', () => {
    const ids = buildSarifRules().map((rule) => rule.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain(GENERIC_RULE_ID);
  });
});

describe('reasonCodeToRuleId parity with schemas/reason-codes.json', () => {
  it('maps every dedicated code to exactly one declared rule', () => {
    const mapped = failingCodes
      .map((code) => [code, reasonCodeToRuleId(code)] as const)
      .filter(([, ruleId]) => ruleId !== undefined);

    expect(mapped.map(([code]) => code).sort()).toEqual([
      'CIRCUIT_OPEN',
      'MILESTONE_GATE_SKIPPED',
      'RATE_BUDGET_EXHAUSTED',
    ]);
    for (const [, ruleId] of mapped) {
      expect([...ruleIds].filter((id) => id === ruleId)).toHaveLength(1);
    }
    const dedicated = mapped.map(([, ruleId]) => ruleId);
    expect(new Set(dedicated).size).toBe(dedicated.length);
  });

  it('never returns a rule id that buildSarifRules does not declare', () => {
    for (const code of catalog.map((entry) => entry.code)) {
      const ruleId = reasonCodeToRuleId(code);
      if (ruleId !== undefined) expect(ruleIds.has(ruleId)).toBe(true);
    }
  });

  it('returns undefined for passing, unmapped and unknown codes', () => {
    expect(reasonCodeToRuleId('SUCCESS')).toBeUndefined();
    expect(reasonCodeToRuleId('TRUSTLINE_MISSING')).toBeUndefined();
    expect(reasonCodeToRuleId('NOT_A_REAL_CODE')).toBeUndefined();
    expect(reasonCodeToRuleId('')).toBeUndefined();
    expect(reasonCodeToRuleId(undefined)).toBeUndefined();
  });
});
