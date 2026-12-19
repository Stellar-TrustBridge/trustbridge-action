/**
 * Issue #1050 — scripts/check-map-paths.js is wired into package.json,
 * refresh-dist.yml (after the build) and the maintainer checklist.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';

const root = path.resolve(__dirname, '..');
const read = (p: string): string => fs.readFileSync(path.join(root, p), 'utf8');

describe('map-paths:check wiring (Issue #1050)', () => {
  it('package.json exposes npm run map-paths:check', () => {
    const pkg = JSON.parse(read('package.json')) as { scripts: Record<string, string> };
    expect(pkg.scripts['map-paths:check']).toBe('node scripts/check-map-paths.js');
    expect(fs.existsSync(path.join(root, 'scripts/check-map-paths.js'))).toBe(true);
  });

  it('refresh-dist.yml runs it after npm run build', () => {
    const wf = read('.github/workflows/refresh-dist.yml');
    const build = wf.indexOf('run: npm run build');
    const check = wf.indexOf('run: npm run map-paths:check');
    expect(build).toBeGreaterThan(-1);
    expect(check).toBeGreaterThan(build);
  });

  it('is documented in docs/MAINTAINER_CHECKLIST.md', () => {
    expect(read('docs/MAINTAINER_CHECKLIST.md')).toContain('npm run map-paths:check');
  });

  describe('CLI behaviour (against a throwaway repo copy)', () => {
    const run = (map: object | null): ReturnType<typeof spawnSync> => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-map-cli-'));
      fs.mkdirSync(path.join(tmp, 'scripts'));
      fs.copyFileSync(path.join(root, 'scripts/check-map-paths.js'), path.join(tmp, 'scripts/check-map-paths.js'));
      fs.mkdirSync(path.join(tmp, 'dist'));
      if (map) fs.writeFileSync(path.join(tmp, 'dist/index.js.map'), JSON.stringify(map));
      try {
        return spawnSync('node', ['scripts/check-map-paths.js'], { cwd: tmp, encoding: 'utf8' });
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    };

    it('happy path: exits 0 and reports the count for repo-relative sources', () => {
      const r = run({ version: 3, mappings: '', sources: ['src/index.ts'] });
      expect(r.status).toBe(0);
      expect(String(r.stdout)).toContain('checked 1 source map(s)');
    });

    it('exits 1 on a machine-specific absolute source path', () => {
      const r = run({ version: 3, mappings: '', sources: ['/home/runner/work/src/index.ts'] });
      expect(r.status).toBe(1);
      expect(String(r.stderr)).toContain('is absolute');
      expect(String(r.stderr)).toContain('Source-map path check failed');
    });

    it('exits 1 when dist/ contains no source maps', () => {
      const r = run(null);
      expect(r.status).toBe(1);
      expect(String(r.stderr)).toContain('no source maps found');
    });
  });
});
