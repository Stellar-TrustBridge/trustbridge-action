/**
 * Issue #1053 — actionlint must run over .github/workflows and docs/examples
 * using .actionlint.yaml, pinned by SHA.
 */
import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';

const root = path.resolve(__dirname, '..');
const read = (p: string): string => fs.readFileSync(path.join(root, p), 'utf8');

type Step = { name?: string; run?: string; uses?: string };
type Workflow = { jobs: Record<string, { steps: Step[] }> };

const SHA40 = /[0-9a-f]{40}/;

/** Returns the reasons a step's pinning is unsafe (empty = pinned). */
export function pinProblems(step: Step): string[] {
  const text = `${step.uses ?? ''}\n${step.run ?? ''}`;
  const problems: string[] = [];
  if (/rhysd\/actionlint(?!\/)/.test(text) && /@(v?\d|main|master)/.test(step.uses ?? '')) problems.push('unpinned-ref');
  if (/raw\.githubusercontent\.com\/rhysd\/actionlint\/(main|master|v\d)/.test(text)) problems.push('mutable-script-ref');
  return problems;
}

describe('actionlint CI job (Issue #1053)', () => {
  const wf = yaml.load(read('.github/workflows/workflow-security.yml')) as Workflow;
  const steps = wf.jobs['actionlint']?.steps ?? [];
  const run = steps.find((s) => s.name === 'Run actionlint');
  const install = steps.find((s) => s.name === 'Install actionlint');

  it('happy path: lints workflows and examples with .actionlint.yaml', () => {
    expect(run?.run).toContain('-config-file .actionlint.yaml');
    expect(run?.run).toContain('.github/workflows/*.yml');
    expect(run?.run).toContain('docs/examples/*.yml');
    expect(fs.existsSync(path.join(root, '.actionlint.yaml'))).toBe(true);
  });

  it('pins the installer script to a full commit SHA and a fixed version', () => {
    expect(install?.run).toMatch(new RegExp(`rhysd/actionlint/${SHA40.source}/scripts/download-actionlint.bash\\)? 1\\.7\\.\\d+`));
    expect(pinProblems(install!)).toEqual([]);
  });

  it('failure path: mutable refs are rejected', () => {
    expect(pinProblems({ uses: 'rhysd/actionlint@v1' })).toContain('unpinned-ref');
    expect(pinProblems({ run: 'bash <(curl https://raw.githubusercontent.com/rhysd/actionlint/main/scripts/download-actionlint.bash)' })).toContain('mutable-script-ref');
  });

  it('failure path: the path filters trigger on every linted location', () => {
    const raw = read('.github/workflows/workflow-security.yml');
    for (const p of ["'.github/workflows/**'", "'.actionlint.yaml'", "'docs/examples/**'"]) expect(raw).toContain(p);
  });
});

describe('.actionlint.yaml suppressions (Issue #1053)', () => {
  const cfg = yaml.load(read('.actionlint.yaml')) as { paths?: Record<string, { ignore: string[] }> };

  it('scopes per-file suppressions to existing files/globs', () => {
    for (const glob of Object.keys(cfg.paths ?? {})) {
      const dir = path.dirname(glob.replace(/\*\*.*$/, 'x'));
      expect(fs.existsSync(path.join(root, dir))).toBe(true);
      if (!glob.includes('*')) expect(fs.existsSync(path.join(root, glob))).toBe(true);
    }
  });

  it('every example workflow parses as YAML', () => {
    const dir = path.join(root, 'docs/examples');
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.yml'))) {
      expect(() => yaml.load(fs.readFileSync(path.join(dir, f), 'utf8'))).not.toThrow();
    }
  });

  it('fixed examples keep their corrected expressions', () => {
    expect(read('docs/examples/trustbridge-caller.yml')).toMatch(/inputs:[\s\S]*issue_number:/);
    expect(read('docs/examples/cron-revalidation.yml')).toContain('if: ${{ !github.event.repository.fork }}');
    expect(read('docs/examples/trustbridge-label-gate-branching.yml')).toContain('account_funded: ${{ steps.bounty.outputs.account_funded }}');
  });
});
