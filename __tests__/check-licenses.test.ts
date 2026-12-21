import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const SCRIPT = path.resolve(__dirname, '..', 'scripts', 'check-licenses.js');

interface RunResult {
  status: number;
  output: string;
}

function runCheck(cwd: string): RunResult {
  try {
    const stdout = execFileSync(process.execPath, [SCRIPT], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { status: 0, output: stdout };
  } catch (err) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return {
      status: typeof e.status === 'number' ? e.status : 1,
      output: `${e.stdout ?? ''}${e.stderr ?? ''}`,
    };
  }
}

function makeFixture(packages: Record<string, { license?: string; licenses?: unknown }>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'check-licenses-'));
  const nodeModules = path.join(root, 'node_modules');
  fs.mkdirSync(nodeModules, { recursive: true });
  for (const [name, pkg] of Object.entries(packages)) {
    const dir = path.join(nodeModules, name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version: '1.0.0', ...pkg }));
  }
  return root;
}

describe('scripts/check-licenses.js', () => {
  const fixtures: string[] = [];

  afterEach(() => {
    while (fixtures.length) {
      fs.rmSync(fixtures.pop() as string, { recursive: true, force: true });
    }
  });

  it('passes when all licenses are allowed', () => {
    const root = makeFixture({
      'allowed-mit': { license: 'MIT' },
      'allowed-apache': { license: 'Apache-2.0' },
    });
    fixtures.push(root);

    const result = runCheck(root);
    expect(result.status).toBe(0);
    expect(result.output).toMatch(/license/i);
  });

  it('fails on a disallowed license', () => {
    const root = makeFixture({
      'bad-gpl': { license: 'GPL-3.0-only' },
    });
    fixtures.push(root);

    const result = runCheck(root);
    expect(result.status).not.toBe(0);
    expect(result.output).toContain('bad-gpl');
    expect(result.output).toMatch(/GPL-3\.0-only/);
  });

  it('fails when a package has no license field', () => {
    const root = makeFixture({
      'missing-license': {},
    });
    fixtures.push(root);

    const result = runCheck(root);
    expect(result.status).not.toBe(0);
    expect(result.output).toContain('missing-license');
    expect(result.output).toMatch(/license/i);
  });

  it('handles a dual-license expression', () => {
    const root = makeFixture({
      'dual-ok': { license: '(MIT OR Apache-2.0)' },
    });
    fixtures.push(root);

    const result = runCheck(root);
    expect(result.status).toBe(0);
    expect(result.output).toMatch(/license/i);
  });
});
