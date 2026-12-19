import * as core from '@actions/core';
import * as github from '@actions/github';
import fetch from 'node-fetch';
import * as horizon from '../src/horizon';
import { run } from '../src/index';
import {
  INPUT_CONFLICT_MATRIX,
  INPUT_CONFLICT_REASON_CODE,
  assertNoInputConflicts,
  detectInputConflicts,
} from '../src/inputs';
import * as fs from 'fs';
import * as path from 'path';

jest.mock('@actions/core');
jest.mock('@actions/github', () => ({
  context: { eventName: 'workflow_dispatch', payload: {}, repo: { owner: 'o', repo: 'r' } },
  getOctokit: jest.fn(),
}));
jest.mock('node-fetch', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('../src/horizon', () => ({
  ...jest.requireActual('../src/horizon'),
  fetchAccount: jest.fn(),
}));

describe('inputs mutually exclusive conflict matrix (Issue #951)', () => {
  it('happy path: defaults and single flags produce no conflicts', () => {
    expect(detectInputConflicts({})).toEqual([]);
    expect(detectInputConflicts({ preflight_only: 'true' })).toEqual([]);
    expect(detectInputConflicts({ fixture_mode: 'true', preflight_only: 'false' })).toEqual([]);
    expect(() => assertNoInputConflicts({ wait_until_funded: 'true' })).not.toThrow();
  });

  it.each(INPUT_CONFLICT_MATRIX.map((r) => [r.id, r.inputs] as const))(
    'detects %s when both are true',
    (id, [a, b]) => {
      const conflicts = detectInputConflicts({ [a]: 'true', [b]: 'yes' });
      expect(conflicts).toHaveLength(1);
      expect(conflicts[0].id).toBe(id);
      expect(conflicts[0].reasonCode).toBe(INPUT_CONFLICT_REASON_CODE);
      expect(conflicts[0].message).toContain(`${a} and ${b} cannot both be true`);
    },
  );

  it('ignores unrecognised / empty values (no false positives)', () => {
    expect(detectInputConflicts({ preflight_only: 'maybe', wait_until_funded: 'true' })).toEqual([]);
    expect(detectInputConflicts({ preflight_only: '', wait_until_funded: '' })).toEqual([]);
  });

  it('reports every conflict in deterministic matrix order', () => {
    const all = { preflight_only: 'true', fixture_mode: '1', wait_until_funded: 'TRUE', use_friendbot: 'yes' };
    expect(detectInputConflicts(all).map((c) => c.id)).toEqual(INPUT_CONFLICT_MATRIX.map((r) => r.id));
    expect(() => assertNoInputConflicts(all)).toThrow(/Conflicting inputs detected \(4\)/);
  });

  it('every matrix input is declared in action.yml and documented', () => {
    const actionYml = fs.readFileSync(path.join(__dirname, '..', 'action.yml'), 'utf8');
    const doc = fs.readFileSync(path.join(__dirname, '..', 'docs', 'INPUT_VALIDATION.md'), 'utf8');
    for (const rule of INPUT_CONFLICT_MATRIX) {
      for (const name of rule.inputs) expect(actionYml).toMatch(new RegExp(`^  ${name}:`, 'm'));
      expect(doc).toContain(`\`${rule.inputs[0]}\` + \`${rule.inputs[1]}\``);
    }
  });
});

describe('run() enforces assertNoInputConflicts at startup (Issue #1085)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  function mockInputs(inputs: Record<string, string>): void {
    (core.getInput as jest.Mock).mockImplementation((name: string) => inputs[name] ?? '');
  }

  it('failure path: preflight_only + wait_until_funded fails fast with INPUT_CONFLICT before any network or Octokit call', async () => {
    mockInputs({
      preflight_only: 'true',
      wait_until_funded: 'true',
      github_token: 'ghs_test',
    });

    await run();

    expect(core.error).toHaveBeenCalledWith(expect.stringContaining(INPUT_CONFLICT_REASON_CODE));
    expect(core.setFailed).toHaveBeenCalledTimes(1);
    const failedMessage = (core.setFailed as jest.Mock).mock.calls[0][0] as string;
    expect(failedMessage).toContain('Conflicting inputs detected (1)');
    expect(failedMessage).toContain('preflight_only and wait_until_funded cannot both be true');
    expect(github.getOctokit).not.toHaveBeenCalled();
    expect(horizon.fetchAccount).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('failure path: fixture_mode + use_friendbot fails fast with INPUT_CONFLICT and makes zero network calls', async () => {
    mockInputs({
      fixture_mode: '1',
      use_friendbot: 'yes',
      github_token: 'ghs_test',
    });

    await run();

    expect(core.setFailed).toHaveBeenCalledTimes(1);
    const failedMessage = (core.setFailed as jest.Mock).mock.calls[0][0] as string;
    expect(failedMessage).toContain(INPUT_CONFLICT_REASON_CODE);
    expect(failedMessage).toContain('fixture_mode and use_friendbot cannot both be true');
    expect(github.getOctokit).not.toHaveBeenCalled();
    expect(horizon.fetchAccount).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('failure path: multiple simultaneous conflicts are all surfaced in deterministic matrix order', async () => {
    mockInputs({
      preflight_only: 'true',
      fixture_mode: 'true',
      wait_until_funded: 'true',
      use_friendbot: 'true',
      github_token: 'ghs_test',
    });

    await run();

    expect(core.setFailed).toHaveBeenCalledTimes(1);
    const failedMessage = (core.setFailed as jest.Mock).mock.calls[0][0] as string;
    expect(failedMessage).toContain('Conflicting inputs detected (4)');
    for (const rule of INPUT_CONFLICT_MATRIX) {
      expect(failedMessage).toContain(`${rule.inputs[0]} and ${rule.inputs[1]} cannot both be true`);
    }
    expect(github.getOctokit).not.toHaveBeenCalled();
    expect(horizon.fetchAccount).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('happy path: non-conflicting inputs proceed past startup conflict check without INPUT_CONFLICT', async () => {
    mockInputs({
      preflight_only: 'true',
      wait_until_funded: 'false',
      github_token: 'ghs_test',
      stellar_address: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
    });

    // Proceed past the conflict gate; downstream preflight completes or throws a non-conflict error.
    try {
      await run();
    } catch {
      // Downstream setup in minimal mock environment is outside conflict-check scope.
    }

    const failedCalls = (core.setFailed as jest.Mock).mock.calls.map((c) => String(c[0]));
    expect(failedCalls.some((msg) => msg.includes(INPUT_CONFLICT_REASON_CODE))).toBe(false);
  });
});
