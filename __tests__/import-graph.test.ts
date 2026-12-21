import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';

/**
 * Import-graph test (Issue #1090): every module in src/ must be reachable from
 * src/index.ts through runtime imports, or be allowlisted below.
 */

const SRC_DIR = path.resolve(__dirname, '..', 'src');

/** Modules not shipped in the action bundle. Remove an entry once it is wired. */
const UNREACHABLE_ALLOWLIST: Record<string, string> = {
  'corePlugins.ts': 'library-only: plugin pipeline; use_plugin_runner is reserved',
  'plugin.ts': 'library-only: plugin API types and registry',
  'pluginRunner.ts': 'library-only: plugin pipeline; use_plugin_runner is reserved',
  'soroban.ts': 'library-only: Soroban inputs are reserved',
  'federation.ts': 'known gap: federation_resolution_enabled is not wired',
  'freshness.ts': 'known gap: check_ledger_freshness is not wired',
  'pluginLoader.ts': 'known gap: trustbridge_plugins_path is not wired',
  'roster.ts': 'known gap: dashboard_roster_* inputs are not wired',
  'webhook.ts': 'known gap: webhook_* inputs are not wired',
};

/** Relative module specifiers that survive compilation (type-only imports are erased). */
function runtimeImports(source: string): string[] {
  const sf = ts.createSourceFile('m.ts', source, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const add = (node?: ts.Node): void => {
    if (node && ts.isStringLiteralLike(node) && node.text.startsWith('.')) found.push(node.text);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const named = clause?.namedBindings;
      const allTypes =
        clause?.isTypeOnly ||
        (!clause?.name && named && ts.isNamedImports(named) && named.elements.length > 0 &&
          named.elements.every((e) => e.isTypeOnly));
      if (!allTypes) add(node.moduleSpecifier);
    } else if (ts.isExportDeclaration(node)) {
      if (!node.isTypeOnly) add(node.moduleSpecifier);
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.getText(sf) === 'require')
    ) {
      add(node.arguments[0]);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

/** `files` maps src-relative POSIX paths to source text. */
function findUnreachable(files: Record<string, string>, entry = 'index.ts'): string[] {
  const seen = new Set<string>();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (seen.has(file)) continue;
    if (!(file in files)) throw new Error(`Module not found: ${file}`);
    seen.add(file);
    for (const spec of runtimeImports(files[file])) {
      const base = path.posix.join(path.posix.dirname(file), spec.replace(/\.js$/, ''));
      const target = [`${base}.ts`, `${base}/index.ts`, base].find((c) => c in files);
      if (target) queue.push(target);
      else if (!spec.endsWith('.json')) throw new Error(`Unresolved import "${spec}" in ${file}`);
    }
  }
  return Object.keys(files).filter((f) => !seen.has(f)).sort();
}

function assertReachable(files: Record<string, string>, allowlist: Record<string, string>): void {
  const unreachable = findUnreachable(files);
  const unexpected = unreachable.filter((f) => !(f in allowlist));
  const stale = Object.keys(allowlist).filter((f) => !unreachable.includes(f));
  const problems: string[] = [];
  if (unexpected.length > 0) problems.push(`Unreachable from src/index.ts: ${unexpected.join(', ')}`);
  if (stale.length > 0) problems.push(`Stale UNREACHABLE_ALLOWLIST entries: ${stale.join(', ')}`);
  if (problems.length > 0) throw new Error(problems.join('\n'));
}

describe('src import graph', () => {
  it('every module is reachable from index.ts or allowlisted', () => {
    const files: Record<string, string> = {};
    for (const name of fs.readdirSync(SRC_DIR, { recursive: true }) as string[]) {
      if (name.endsWith('.ts') && !name.endsWith('.d.ts')) {
        files[name.split(path.sep).join('/')] = fs.readFileSync(path.join(SRC_DIR, name), 'utf8');
      }
    }
    expect(() => assertReachable(files, UNREACHABLE_ALLOWLIST)).not.toThrow();
  });

  it('follows transitive, re-export and dynamic imports, including cycles', () => {
    const files = {
      'index.ts': "import { a } from './a';",
      'a.ts': "export * from './b'; import './index';",
      'b.ts': "await import('./c');",
      'c.ts': '',
    };
    expect(findUnreachable(files)).toEqual([]);
  });

  it('fails when a module loses its last import', () => {
    expect(() => assertReachable({ 'index.ts': '', 'lost.ts': '' }, {})).toThrow(/Unreachable.*lost\.ts/);
  });

  it('fails when a module is imported only for its types', () => {
    const files = { 'index.ts': "import type { T } from './t'; import { type U } from './u';", 't.ts': '', 'u.ts': '' };
    expect(() => assertReachable(files, {})).toThrow(/t\.ts, u\.ts/);
  });

  it('fails when an allowlisted module has become reachable', () => {
    const files = { 'index.ts': "import './a';", 'a.ts': '' };
    expect(() => assertReachable(files, { 'a.ts': 'reason' })).toThrow(/Stale.*a\.ts/);
  });
});
