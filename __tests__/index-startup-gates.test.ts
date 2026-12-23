/**
 * Issues #1083, #1084, #1085 — startup gates exercised through run().
 */
import * as core from '@actions/core';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import fetch from 'node-fetch';
import * as horizon from '../src/horizon';
import { run } from '../src/index';

jest.mock('@actions/core');
jest.mock('@actions/github', () => ({
  context: {
    eventName: 'workflow_dispatch',
    actor: 'alice',
    payload: {},
    repo: { owner: 'o', repo: 'r' },
  },
  getOctokit: jest.fn(),
}));
jest.mock('node-fetch', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('../src/horizon', () => ({
  ...jest.requireActual('../src/horizon'),
  fetchAccount: jest.fn(),
}));

function setInputs(inputs: Record<string, string>): void {
  (core.getInput as jest.Mock).mockImplementation((name: string) => inputs[name] ?? '');
}

const outputs = (): Record<string, unknown> =>
  Object.fromEntries((core.setOutput as jest.Mock).mock.calls.map(([k, v]) => [k, v]));

let workspace: string;
beforeEach(() => {
  jest.clearAllMocks();
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-gates-'));
  process.env.GITHUB_WORKSPACE = workspace;
});
afterEach(() => {
  fs.rmSync(workspace, { recursive: true, force: true });
  delete process.env.GITHUB_WORKSPACE;
});

describe('assertNoInputConflicts at startup (Issue #1085)', () => {
  it('fails fast with INPUT_CONFLICT for preflight_only + wait_until_funded', async () => {
    setInputs({ github_token: 'ghs_x', preflight_only: 'true', wait_until_funded: 'true' });
    await run();
    const msg = (core.setFailed as jest.Mock).mock.calls[0][0] as string;
    expect(msg).toMatch(/Conflicting inputs detected \(1\)/);
    expect(msg).toMatch(/INPUT_CONFLICT: preflight_only and wait_until_funded/);
    expect(horizon.fetchAccount).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('reports every conflict when several pairs are enabled', async () => {
    setInputs({
      github_token: 'ghs_x',
      preflight_only: 'true',
      fixture_mode: 'true',
      wait_until_funded: 'true',
      use_friendbot: 'true',
    });
    await run();
    expect((core.setFailed as jest.Mock).mock.calls[0][0]).toMatch(/Conflicting inputs detected \(4\)/);
    expect(core.error).toHaveBeenCalledTimes(4);
  });

  it('does not report a conflict for consistent inputs', async () => {
    setInputs({ github_token: 'ghs_x', preflight_only: 'true', wait_until_funded: 'false', skip_for_maintainers: 'true', maintainers_allowlist: 'alice' });
    await run();
    expect(core.setFailed).not.toHaveBeenCalled();
  });
});

describe('github_app_token via resolveGitHubAuthToken (Issue #1083)', () => {
  const skipAlice = { skip_for_maintainers: 'true', maintainers_allowlist: 'alice' };

  it('accepts github_app_token alone and masks it', async () => {
    setInputs({ github_app_token: 'ghs_app', ...skipAlice });
    await run();
    expect(core.setFailed).not.toHaveBeenCalled();
    expect(core.setSecret).toHaveBeenCalledWith('ghs_app');
  });

  it('masks both tokens when both are supplied', async () => {
    setInputs({ github_token: 'ghs_tok', github_app_token: 'ghs_app', ...skipAlice });
    await run();
    expect(core.setSecret).toHaveBeenCalledWith('ghs_tok');
    expect(core.setSecret).toHaveBeenCalledWith('ghs_app');
  });

  it('fails with an actionable message when neither token is set', async () => {
    setInputs({ ...skipAlice });
    await run();
    expect(core.setFailed).toHaveBeenCalledWith(
      expect.stringMatching(/provide either `github_token` or `github_app_token`/),
    );
    expect(horizon.fetchAccount).not.toHaveBeenCalled();
  });

  it('treats whitespace-only tokens as missing', async () => {
    setInputs({ github_token: '   ', github_app_token: '  ', ...skipAlice });
    await run();
    expect(core.setFailed).toHaveBeenCalledWith(expect.stringMatching(/Missing GitHub authentication token/));
  });
});

describe('skip_for_maintainers gate (Issue #1084)', () => {
  it('skips with MAINTAINER_SKIPPED when the actor is in maintainers_allowlist', async () => {
    setInputs({ github_token: 'ghs_x', skip_for_maintainers: 'true', maintainers_allowlist: 'bob, @alice' });
    await run();
    expect(outputs()).toMatchObject({ reason_code: 'MAINTAINER_SKIPPED', ready: 'true', account_funded: 'true', trustline_exists: 'true', checks_json: '[]' });
    expect(horizon.fetchAccount).not.toHaveBeenCalled();
  });

  it('skips when the actor is listed in the configured codeowners_path', async () => {
    fs.writeFileSync(path.join(workspace, 'OWNERS'), '* @alice\n');
    setInputs({ github_token: 'ghs_x', skip_for_maintainers: 'true', codeowners_path: 'OWNERS' });
    await run();
    expect(outputs().reason_code).toBe('MAINTAINER_SKIPPED');
  });

  it('honours the deprecated skip_if_maintainer alias', async () => {
    setInputs({ github_token: 'ghs_x', skip_if_maintainer: 'true', maintainers_allowlist: 'alice' });
    await run();
    expect(outputs().reason_code).toBe('MAINTAINER_SKIPPED');
  });

  it('does not skip a non-maintainer actor', async () => {
    setInputs({ github_token: 'ghs_x', skip_for_maintainers: 'true', maintainers_allowlist: 'bob' });
    await run().catch(() => undefined);
    expect(outputs().reason_code).not.toBe('MAINTAINER_SKIPPED');
  });

  it('does not skip when skip_for_maintainers is false even if the actor is a maintainer', async () => {
    setInputs({ github_token: 'ghs_x', skip_for_maintainers: 'false', skip_if_maintainer: 'true', maintainers_allowlist: 'alice' });
    await run().catch(() => undefined);
    expect(outputs().reason_code).not.toBe('MAINTAINER_SKIPPED');
    expect(core.warning).toHaveBeenCalledWith(expect.stringMatching(/disagree/));
  });
});
