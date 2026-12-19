/**
 * Issue #1051 — `npm run preview:comment -- <fixture>` renders a comment offline.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';

const root = path.resolve(__dirname, '..');
const run = (...args: string[]) =>
  spawnSync('npx', ['tsx', 'scripts/preview-comment.ts', ...args], { cwd: root, encoding: 'utf8', timeout: 60_000 });

describe('preview:comment (Issue #1051)', () => {
  it('is exposed as an npm script and documented in CONTRIBUTING.md', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
    expect(pkg.scripts['preview:comment']).toBe('tsx scripts/preview-comment.ts');
    expect(fs.readFileSync(path.join(root, 'CONTRIBUTING.md'), 'utf8')).toContain('npm run preview:comment');
  });

  it.each(['fixtures/account-funded.json', 'fixtures/account-no-trustline.json', 'fixtures/account-low-balance.json'])(
    'happy path: renders %s offline, exits 0 and prints the comment marker',
    (fixture) => {
      const r = run(fixture);
      expect(r.status).toBe(0);
      expect(r.stdout).toContain('<!-- trustbridge-action');
    },
  );

  it('failure path: a missing fixture exits 1 with usage', () => {
    const r = run('fixtures/does-not-exist.json');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('Fixture file not found');
    expect(r.stderr).toContain('npm run preview:comment');
  });

  it('failure path: malformed JSON and non-object fixtures exit 1 with a clear message', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-preview-'));
    try {
      const bad = path.join(dir, 'bad.json');
      fs.writeFileSync(bad, '{not json');
      const r1 = run(bad);
      expect(r1.status).toBe(1);
      expect(r1.stderr).toContain('not valid JSON');
      const arr = path.join(dir, 'arr.json');
      fs.writeFileSync(arr, '[]');
      const r2 = run(arr);
      expect(r2.status).toBe(1);
      expect(r2.stderr).toContain('must be a JSON object');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
