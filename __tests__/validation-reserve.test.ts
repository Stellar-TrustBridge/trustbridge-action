/**
 * Issues #1030 and #1031 — reserve computation and validateDynamicReserve.
 */
import * as fs from 'fs';
import * as path from 'path';
import {
  computeBaseReserveRequirement,
  computeEffectiveReserveRequirement,
  validateDynamicReserve,
} from '../src/validation';

const state = (subentryCount = 0, numSponsoring = 0, numSponsored = 0) => ({
  subentryCount,
  numSponsoring,
  numSponsored,
});

describe('computeBaseReserveRequirement: (2 + subentries + sponsoring - sponsored) * base', () => {
  it.each([
    ['zero subentries', state(), undefined, 1],
    ['many trustlines', state(100), undefined, 51],
    ['sponsoring entries for others', state(1, 4), undefined, 3.5],
    ['entries sponsored by others', state(5, 0, 3), undefined, 2],
    ['sponsoring and sponsored together', state(2, 3, 1), undefined, 3],
    ['a custom base reserve', state(2), 1, 4],
    ['a very large subentry count', state(1_000), undefined, 501],
  ])('%s', (_label, input, base, expected) => {
    expect(computeBaseReserveRequirement(input, base)).toBe(expected);
  });

  it('never goes below zero when sponsorship exceeds the reserve entries', () => {
    expect(computeBaseReserveRequirement(state(0, 0, 50))).toBe(0);
  });

  it('treats negative, fractional and non-finite counters safely', () => {
    expect(computeBaseReserveRequirement(state(-5, NaN, Infinity))).toBe(1);
    expect(computeBaseReserveRequirement(state(2.9))).toBe(2);
  });
});

describe('computeEffectiveReserveRequirement', () => {
  it('returns the dynamic requirement when it exceeds the configured floor', () => {
    expect(computeEffectiveReserveRequirement(1.5, state(10))).toBe(6);
  });

  it('never drops below the configured floor', () => {
    expect(computeEffectiveReserveRequirement(5, state(0))).toBe(5);
  });

  it('adds the buffer to the dynamic requirement', () => {
    expect(computeEffectiveReserveRequirement(0, state(0), { bufferXlm: 0.25 })).toBe(1.25);
  });

  it('treats a non-finite floor as 0', () => {
    expect(computeEffectiveReserveRequirement(NaN, state(0))).toBe(1);
  });
});

describe('validateDynamicReserve', () => {
  const catalog: Array<{ code: string }> = JSON.parse(
    fs.readFileSync(path.join(__dirname, '..', 'schemas', 'reason-codes.json'), 'utf8'),
  ).codes;
  const errorHandling = fs.readFileSync(
    path.join(__dirname, '..', 'docs', 'ERROR_HANDLING.md'),
    'utf8',
  );

  it('passes with a balance exactly at the reserve', () => {
    const result = validateDynamicReserve(state(), 1);
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.totalRequirement).toBe(1);
  });

  it('fails one stroop under the reserve with an explanatory error', () => {
    const result = validateDynamicReserve(state(), 0.9999999);
    expect(result.valid).toBe(false);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatch(/below the dynamically computed reserve requirement of 1/);
  });

  it('includes the buffer in the requirement', () => {
    expect(validateDynamicReserve(state(), 1, { bufferXlm: 0.5 }).valid).toBe(false);
    expect(validateDynamicReserve(state(), 1.5, { bufferXlm: 0.5 }).valid).toBe(true);
  });

  it.each([NaN, Infinity, -Infinity])('rejects a malformed balance (%s)', (balance) => {
    const result = validateDynamicReserve(state(), balance);
    expect(result.valid).toBe(false);
    expect(result.errors[0]).toMatch(/actualXlmBalance must be a finite number/);
  });

  it('warns, without failing, when a counter was malformed', () => {
    const result = validateDynamicReserve(state(-1), 10);
    expect(result.valid).toBe(true);
    expect(result.warnings.some((w) => w.includes('subentryCount was invalid'))).toBe(true);
  });

  it('warns on a thin margin above the reserve', () => {
    const result = validateDynamicReserve(state(), 1.1);
    expect(result.valid).toBe(true);
    expect(result.warnings.join(' ')).toMatch(/by less than 0.5 XLM/);
  });

  it('does not set a reason code itself; the check layer maps it to RESERVE_TOO_LOW', () => {
    expect(validateDynamicReserve(state(), 0).reasonCode).toBeUndefined();
  });

  it('RESERVE_TOO_LOW exists in the catalog and is documented in ERROR_HANDLING.md', () => {
    expect(catalog.map((c) => c.code)).toContain('RESERVE_TOO_LOW');
    expect(errorHandling).toContain('`RESERVE_TOO_LOW`');
  });
});
