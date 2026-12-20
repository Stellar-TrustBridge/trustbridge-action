import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const ROOT = path.resolve(__dirname, '..');
const NORMALIZE = path.join(ROOT, 'scripts', 'normalize-maps.js');
const CHECK = path.join(ROOT, 'scripts', 'check-map-paths.js');

function makeTmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'map-paths-'));
}

function runNode(script: string, args: string[]): { status: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(process.execPath, [script, ...args], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { status: 0, stdout, stderr: '' };
  } catch (err: any) {
    return {
      status: typeof err.status === 'number' ? err.status : 1,
      stdout: err.stdout ? String(err.stdout) : '',
      stderr: err.stderr ? String(err.stderr) : '',
    };
  }
}

function writeMap(dir: string, name: string, map: unknown): string {
  const file = path.join(dir, name);
  fs.writeFileSync(file, JSON.stringify(map), 'utf8');
  return file;
}

describe('scripts/normalize-maps.js', () => {
  let tmp: string;

  beforeEach(() => {
    tmp = makeTmpDir();
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('normalizes absolute, Windows, and webpack:// source paths', () => {
    const mapFile = writeMap(tmp, 'bundle.js.map', {
      version: 3,
      file: 'bundle.js',
      sources: [
        '/home/runner/work/trustbridge-action/src/index.ts',
        'C:\\Users\\runner\\work\\trustbridge-action\\src\\util.ts',
        'webpack://trustbridge-action/./src/action.ts',
        'src/already-normalized.ts',
      ],
      mappings: 'AAAA',
    });

    const result = runNode(NORMALIZE, [mapFile]);
    expect(result.status).toBe(0);

    const out = JSON.parse(fs.readFileSync(mapFile, 'utf8'));
    expect(out.sources).toEqual([
      'src/index.ts',
      'src/util.ts',
      'src/action.ts',
      'src/already-normalized.ts',
    ]);
    for (const source of out.sources) {
      expect(source).not.toMatch(/^\/|^[A-Za-z]:\\|webpack:\/\//);
    }
  });

  it('is idempotent across repeated runs', () => {
    const mapFile = writeMap(tmp, 'bundle.js.map', {
      version: 3,
      file: 'bundle.js',
      sources: [
        '/home/runner/work/trustbridge-action/src/index.ts',
        'webpack://trustbridge-action/./src/action.ts',
      ],
      mappings: 'AAAA',
    });

    expect(runNode(NORMALIZE, [mapFile]).status).toBe(0);
    const first = fs.readFileSync(mapFile, 'utf8');
    expect(runNode(NORMALIZE, [mapFile]).status).toBe(0);
    const second = fs.readFileSync(mapFile, 'utf8');

    expect(second).toBe(first);
  });

  it('fails on malformed JSON input', () => {
    const mapFile = path.join(tmp, 'broken.js.map');
    fs.writeFileSync(mapFile, '{ not valid json', 'utf8');

    const result = runNode(NORMALIZE, [mapFile]);
    expect(result.status).not.toBe(0);
    expect(result.stderr.length + result.stdout.length).toBeGreaterThan(0);
  });

  it('fails when no map files are provided', () => {
    const result = runNode(NORMALIZE, []);
    expect(result.status).not.toBe(0);
  });
});

describe('scripts/check-map-paths.js', () => {
  let tmp: string;

  beforeEach(() => {
    tmp = makeTmpDir();
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('passes for normalized maps', () => {
    writeMap(tmp, 'bundle.js.map', {
      version: 3,
      file: 'bundle.js',
      sources: ['src/index.ts', 'src/util.ts'],
      mappings: 'AAAA',
    });

    const result = runNode(CHECK, [tmp]);
    expect(result.status).toBe(0);
  });

  it('fails when a map leaks a machine-specific path', () => {
    writeMap(tmp, 'bundle.js.map', {
      version: 3,
      file: 'bundle.js',
      sources: ['/home/runner/work/trustbridge-action/src/index.ts'],
      mappings: 'AAAA',
    });

    const result = runNode(CHECK, [tmp]);
    expect(result.status).not.toBe(0);
  });
});
