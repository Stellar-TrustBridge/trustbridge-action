/**
 * Issues #1028 and #1029 — SARIF level/rule mapping and writeSarifFile failures.
 * Issue #1140 — raise branch coverage of src/sarif.ts.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  GENERIC_RULE_ID,
  SarifValidationError,
  buildSarifOutput,
  buildSarifRules,
  checkLabelToRuleId,
  checkToSarifLevel,
  serializeSarif,
  writeSarifFile,
} from '../src/sarif';
import type { ValidationResult } from '../src/checks';

describe('checkToSarifLevel', () => {
  it('maps a passing check to note and a failing check to error', () => {
    expect(checkToSarifLevel({ passed: true, label: 'x', detail: '' })).toBe('note');
    expect(checkToSarifLevel({ passed: false, label: 'x', detail: '' })).toBe('error');
  });

  it('maps every check outcome to a stable SARIF level', () => {
    const outcomes = [
      { passed: true, label: 'Account funded', detail: '' },
      { passed: false, label: 'Account funded', detail: 'missing' },
      { passed: true, label: 'USDC trustline exists', detail: '' },
      { passed: false, label: 'USDC trustline exists', detail: 'missing' },
      { passed: true, label: 'XLM reserve met', detail: '' },
      { passed: false, label: 'XLM reserve met', detail: 'low' },
      { passed: true, label: 'Horizon reachable', detail: '' },
      { passed: false, label: 'Horizon reachable', detail: 'down' },
      { passed: true, label: 'Asset clawback status', detail: '' },
      { passed: false, label: 'Asset clawback status', detail: 'enabled' },
    ];
    for (const outcome of outcomes) {
      expect(checkToSarifLevel(outcome)).toBe(outcome.passed ? 'note' : 'error');
    }
  });
});

describe('checkLabelToRuleId', () => {
  it.each([
    ['Account funded', 'TB001'],
    ['USDC trustline exists', 'TB002'],
    ['XLM reserve met', 'TB003'],
    ['Horizon reachable', 'TB004'],
    ['Asset clawback status', 'TB005'],
    ['Trustline clawback enabled', 'TB005'],
    ['Home domain match', GENERIC_RULE_ID],
    ['', GENERIC_RULE_ID],
  ])('maps %j to %s', (label, expected) => {
    expect(checkLabelToRuleId(label)).toBe(expected);
  });

  it('only ever returns a rule that buildSarifRules declares', () => {
    const declared = new Set(buildSarifRules().map((rule) => rule.id));
    for (const label of ['Account funded', 'trustline', 'XLM reserve', 'Horizon', 'clawback', 'other']) {
      expect(declared.has(checkLabelToRuleId(label))).toBe(true);
    }
  });
});

describe('buildSarifOutput', () => {
  const baseResult: ValidationResult = {
    valid: true,
    accountFunded: true,
    trustlineExists: true,
    xlmReserveMet: true,
    xlmBalance: '10',
    checks: [],
    reasonCode: 'SUCCESS',
  } as unknown as ValidationResult;

  it('caps results at the configured maximum and records the truncation', () => {
    const checks = Array.from({ length: 1200 }, (_, i) => ({
      passed: false,
      label: `Check ${i}`,
      detail: `detail ${i}`,
    }));
    const doc = buildSarifOutput(
      { ...baseResult, valid: false, checks } as unknown as ValidationResult,
      'USDC',
      'https://horizon.stellar.org',
      'GAAA',
    );
    const results = doc.runs[0].results;
    expect(results.length).toBeLessThanOrEqual(1000);
    expect(results.length).toBeGreaterThan(0);
    expect(doc.runs[0].properties?.truncated).toBe(true);
  });

  it('handles checks with missing locations without throwing', () => {
    const checks = [
      { passed: false, label: 'Account funded', detail: 'missing' },
      { passed: true, label: 'Horizon reachable', detail: '' },
    ];
    const doc = buildSarifOutput(
      { ...baseResult, valid: false, checks } as unknown as ValidationResult,
      'USDC',
      'https://horizon.stellar.org',
      'GAAA',
    );
    const results = doc.runs[0].results;
    expect(results).toHaveLength(2);
    for (const result of results) {
      expect(result.ruleId).toBeTruthy();
      expect(result.level).toBe(result.ruleId === 'TB001' ? 'error' : 'note');
    }
  });

  it('maps every check outcome to the expected SARIF level in the output', () => {
    const checks = [
      { passed: true, label: 'Account funded', detail: '' },
      { passed: false, label: 'USDC trustline exists', detail: 'missing' },
      { passed: true, label: 'XLM reserve met', detail: '' },
      { passed: false, label: 'Horizon reachable', detail: 'down' },
    ];
    const doc = buildSarifOutput(
      { ...baseResult, valid: false, checks } as unknown as ValidationResult,
      'USDC',
      'https://horizon.stellar.org',
      'GAAA',
    );
    const levels = doc.runs[0].results.map((r) => r.level);
    expect(levels).toEqual(['note', 'error', 'note', 'error']);
  });
});

describe('writeSarifFile failure paths', () => {
  let workspace: string;
  const result: ValidationResult = {
    valid: true,
    accountFunded: true,
    trustlineExists: true,
    xlmReserveMet: true,
    xlmBalance: '10',
    checks: [],
    reasonCode: 'SUCCESS',
  } as unknown as ValidationResult;

  beforeEach(() => {
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'sarif-'));
  });
  afterEach(() => fs.rmSync(workspace, { recursive: true, force: true }));

  it('throws SarifValidationError and writes nothing for an invalid document', () => {
    let error: unknown;
    try {
      writeSarifFile({ version: '2.1.0', runs: 'not-an-array' }, 'out.sarif', workspace);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(SarifValidationError);
    expect((error as SarifValidationError).name).toBe('SarifValidationError');
    expect((error as SarifValidationError).violations.length).toBeGreaterThan(0);
    expect((error as Error).message).toContain('SARIF 2.1.0 schema validation');
    expect(fs.existsSync(path.join(workspace, 'out.sarif'))).toBe(false);
  });

  it('serializeSarif drops undefined fields before validation', () => {
    expect(JSON.parse(serializeSarif({ a: 1, b: undefined }))).toEqual({ a: 1 });
  });

  it('rejects an output path outside the workspace after validating', () => {
    const doc = buildSarifOutput(result, 'USDC', 'https://horizon.stellar.org', 'GAAA');
    expect(() => writeSarifFile(doc, '../escape.sarif', workspace)).toThrow(/inside the workspace/);
    expect(() => writeSarifFile(doc, '.', workspace)).toThrow(/inside the workspace/);
  });

  it('writes a valid document and returns its absolute path', () => {
    const doc = buildSarifOutput(result, 'USDC', 'https://horizon.stellar.org', 'GAAA');
    const written = writeSarifFile(doc, 'nested/out.sarif', workspace);
    expect(written).toBe(path.join(workspace, 'nested', 'out.sarif'));
    expect(JSON.parse(fs.readFileSync(written, 'utf8')).version).toBe('2.1.0');
  });

  it('surfaces a write failure when the target path is a directory', () => {
    const doc = buildSarifOutput(result, 'USDC', 'https://horizon.stellar.org', 'GAAA');
    const dirTarget = path.join(workspace, 'as-dir.sarif');
    fs.mkdirSync(dirTarget);
    expect(() => writeSarifFile(doc, 'as-dir.sarif', workspace)).toThrow();
  });

  it('surfaces a write failure when the parent path is a file', () => {
    const doc = buildSarifOutput(result, 'USDC', 'https://horizon.stellar.org', 'GAAA');
    fs.writeFileSync(path.join(workspace, 'blocker'), 'not a directory');
    expect(() => writeSarifFile(doc, 'blocker/out.sarif', workspace)).toThrow();
  });
});
