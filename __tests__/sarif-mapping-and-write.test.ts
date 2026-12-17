/**
 * Issues #1028 and #1029 — SARIF level/rule mapping and writeSarifFile failures.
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
});
