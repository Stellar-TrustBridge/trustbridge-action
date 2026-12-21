import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';

/**
 * Schema parity test (Issue #769).
 *
 * Guards against drift between the inputs declared in `action.yml` and the
 * input keys understood by `src/inputs.ts`. CI fails when an input is added
 * to one side only, which would otherwise produce undocumented inputs or
 * dead config for Wave consumers.
 */

const repoRoot = path.resolve(__dirname, '..');
const actionYmlPath = path.join(repoRoot, 'action.yml');
const inputsTsPath = path.join(repoRoot, 'src', 'inputs.ts');

/**
 * Extract the top-level `inputs:` keys from action.yml.
 *
 * We intentionally avoid a YAML dependency: the `inputs:` block is a flat
 * mapping of input names at a fixed indentation, so a line scan is stable
 * and dependency-free.
 */
export function parseActionYmlInputs(yaml: string): string[] {
  const lines = yaml.split(/\r?\n/);
  const inputs: string[] = [];
  let inInputs = false;
  let inputsIndent = -1;

  for (const line of lines) {
    if (!inInputs) {
      const match = /^(\s*)inputs:\s*$/.exec(line);
      if (match) {
        inInputs = true;
        inputsIndent = match[1].length;
      }
      continue;
    }

    // Blank lines and comments do not end the block.
    if (line.trim() === '' || line.trim().startsWith('#')) {
      continue;
    }

    const indent = line.length - line.trimStart().length;

    // A line at or before the `inputs:` indentation ends the block.
    if (indent <= inputsIndent) {
      break;
    }

    // Direct children of `inputs:` are the input names.
    const childMatch = /^(\s*)([A-Za-z0-9_]+):\s*$/.exec(line);
    if (childMatch && childMatch[1].length === inputsIndent + 2) {
      inputs.push(childMatch[2]);
    }
  }

  return inputs;
}

/**
 * Extract the input keys declared in `src/inputs.ts`.
 *
 * Inputs are declared as keys of the `Inputs` interface (or type). We scan
 * the interface body for `name:` / `name?:` property declarations.
 */
export function parseInputsTsKeys(source: string): string[] {
  const keys: string[] = [];
  const interfaceMatch = /(?:export\s+)?interface\s+Inputs\b[^{]*\{([\s\S]*?)\n\}/.exec(
    source,
  );

  if (!interfaceMatch) {
    return keys;
  }

  const body = interfaceMatch[1];
  const propRegex = /^\s*([A-Za-z0-9_]+)\??\s*:/gm;
  let match: RegExpExecArray | null;
  while ((match = propRegex.exec(body)) !== null) {
    keys.push(match[1]);
  }

  return keys;
}

/**
 * Compute the symmetric difference between two input name lists.
 * Returns the names present in `a` but not `b`, and vice versa.
 */
export function diffInputs(
  a: string[],
  b: string[],
): { onlyInA: string[]; onlyInB: string[] } {
  const setA = new Set(a);
  const setB = new Set(b);
  return {
    onlyInA: a.filter((name) => !setB.has(name)),
    onlyInB: b.filter((name) => !setA.has(name)),
  };
}

function assertParity(actionInputs: string[], tsInputs: string[]): void {
  const { onlyInA, onlyInB } = diffInputs(actionInputs, tsInputs);
  const problems: string[] = [];

  if (onlyInA.length > 0) {
    problems.push(
      `Declared in action.yml but missing from src/inputs.ts: ${onlyInA.join(', ')}`,
    );
  }
  if (onlyInB.length > 0) {
    problems.push(
      `Declared in src/inputs.ts but missing from action.yml: ${onlyInB.join(', ')}`,
    );
  }

  if (problems.length > 0) {
    throw new Error(`Input schema drift detected:\n${problems.join('\n')}`);
  }
}

describe('inputs.ts / action.yml schema parity', () => {
  it('keeps action.yml and src/inputs.ts inputs in sync (happy path)', () => {
    const actionYml = fs.readFileSync(actionYmlPath, 'utf8');
    const inputsTs = fs.readFileSync(inputsTsPath, 'utf8');

    const actionInputs = parseActionYmlInputs(actionYml);
    const tsInputs = parseInputsTsKeys(inputsTs);

    expect(actionInputs.length).toBeGreaterThan(0);
    expect(tsInputs.length).toBeGreaterThan(0);

    expect(() => assertParity(actionInputs, tsInputs)).not.toThrow();
  });

  it('detects an input declared only in action.yml (failure path)', () => {
    const actionInputs = ['horizon_url', 'ghost_input'];
    const tsInputs = ['horizon_url'];

    expect(() => assertParity(actionInputs, tsInputs)).toThrow(
      /Declared in action\.yml but missing from src\/inputs\.ts: ghost_input/,
    );
  });

  it('detects an input declared only in src/inputs.ts (failure path)', () => {
    const actionInputs = ['horizon_url'];
    const tsInputs = ['horizon_url', 'orphan_input'];

    expect(() => assertParity(actionInputs, tsInputs)).toThrow(
      /Declared in src\/inputs\.ts but missing from action\.yml: orphan_input/,
    );
  });

  it('parses action.yml inputs block correctly', () => {
    const yaml = [
      'name: test',
      'inputs:',
      '  alpha:',
      '    description: "a"',
      '  beta:',
      '    description: "b"',
      'outputs:',
      '  gamma:',
      '    description: "c"',
    ].join('\n');

    expect(parseActionYmlInputs(yaml)).toEqual(['alpha', 'beta']);
  });

  it('parses inputs.ts interface keys correctly', () => {
    const source = [
      'export interface Inputs {',
      '  alpha: string;',
      '  beta?: number;',
      '}',
    ].join('\n');

    expect(parseInputsTsKeys(source)).toEqual(['alpha', 'beta']);
  });
});

/**
 * Inputs declared in action.yml that the run path does not consume. They have
 * NO effect today. Remove an entry when the input is wired (Issue #1091).
 */
const RESERVED_INPUTS: string[] = [
  'min_trustline_limit',
  'min_asset_balance',
  'assignee_address_map',
  'preflight_only',
  'use_actions_cache_backend',
  'github_app_token',
  'summary_emoji_free',
  'webhook_url',
  'webhook_secret',
  'webhook_secret_previous',
  'webhook_timeout_ms',
  'webhook_auth_mode',
  'webhook_oidc_audience',
  'preset',
  'fixture_mode',
  'fixture_path',
  'dashboard_webhook_url',
  'onboarding_checklist',
  'check_ledger_freshness',
  'max_ledger_lag_seconds',
  'ledger_freshness_fail_on_stale',
  'network_passphrase',
  'write_validation_json',
  'validation_json_path',
  'trustbridge_plugins_path',
  'use_plugin_runner',
  'claimable_balance_policy',
  'sep0010_challenge_xdr',
  'unauthorized_trustline_policy',
  'clawback_strict_mode',
  'skip_for_maintainers',
  'maintainers_allowlist',
  'horizon_pin_fingerprint',
  'federation_resolution_enabled',
  'horizon_url_allowlist',
  'dashboard_roster_url',
  'dashboard_roster_secret',
  'dashboard_roster_timeout_ms',
  'dashboard_roster_allow_http',
  'soroban_full_roster',
  'soroban_roster_page_limit',
  'custom_comment_template_path',
  'codeowners_path',
  'github_username',
  'previous_validation_path',
  'privacy_mode',
  'soroban_rpc_url',
  'contract_id',
];

/**
 * Return the inputs that `source` reads via `getInput` and passes to a consumer.
 *
 * A read bound to a variable counts only if that variable is referenced again
 * outside log calls. Local helpers that forward a parameter to `getInput`
 * (e.g. `resolveLinkOverride`) count as reads of the literal passed to them.
 */
export function findConsumedInputs(source: string): Set<string> {
  const sf = ts.createSourceFile('index.ts', source, ts.ScriptTarget.Latest, true);
  const nodes: ts.Node[] = [];
  const collect = (node: ts.Node): void => {
    nodes.push(node);
    ts.forEachChild(node, collect);
  };
  collect(sf);

  const calls = nodes.filter(ts.isCallExpression);
  const calleeName = (call: ts.CallExpression): string =>
    ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text : call.expression.getText(sf);
  const readers = new Set(['getInput', 'getBooleanInput', 'getMultilineInput']);

  for (const call of calls) {
    const arg = call.arguments[0];
    if (!readers.has(calleeName(call)) || !arg || !ts.isIdentifier(arg)) continue;
    for (let n: ts.Node = call; n; n = n.parent) {
      if (ts.isFunctionLike(n) && n.parameters[0]?.name.getText(sf) === arg.text) {
        if (n.name) readers.add(n.name.getText(sf));
        else if (ts.isVariableDeclaration(n.parent)) readers.add(n.parent.name.getText(sf));
        break;
      }
    }
  }

  const isLogOnly = (node: ts.Node): boolean => {
    for (let n = node.parent; n; n = n.parent) {
      if (
        ts.isCallExpression(n) &&
        /^(logger\.\w+|core\.(debug|info)|emitInputsLogRecord)$/.test(n.expression.getText(sf))
      ) {
        return true;
      }
      if (ts.isStatement(n)) return false;
    }
    return false;
  };
  const isUsed = (decl: ts.VariableDeclaration): boolean => {
    const names = new Set(
      ts.isIdentifier(decl.name)
        ? [decl.name.text]
        : decl.name.elements.filter(ts.isBindingElement).map((e) => e.name.getText(sf)),
    );
    return nodes.some(
      (n) =>
        ts.isIdentifier(n) &&
        names.has(n.text) &&
        (n.pos < decl.pos || n.end > decl.end) &&
        !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) &&
        !(ts.isPropertyAssignment(n.parent) && n.parent.name === n) &&
        !isLogOnly(n),
    );
  };

  const consumed = new Set<string>();
  for (const call of calls) {
    const arg = call.arguments[0];
    if (!readers.has(calleeName(call)) || !arg || !ts.isStringLiteralLike(arg)) continue;
    let owner: ts.Node = call;
    while (!ts.isVariableDeclaration(owner) && !ts.isStatement(owner)) owner = owner.parent;
    if (ts.isVariableDeclaration(owner) ? isUsed(owner) : !ts.isExpressionStatement(call.parent) && !isLogOnly(call)) {
      consumed.add(arg.text);
    }
  }
  return consumed;
}

function assertInputsConsumed(declared: string[], source: string, reserved: string[]): void {
  const consumed = findConsumedInputs(source);
  const unused = declared.filter((name) => !consumed.has(name) && !reserved.includes(name));
  const stale = reserved.filter((name) => consumed.has(name) || !declared.includes(name));
  const problems: string[] = [];
  if (unused.length > 0) problems.push(`Declared in action.yml but never consumed: ${unused.join(', ')}`);
  if (stale.length > 0) problems.push(`Stale RESERVED_INPUTS entries: ${stale.join(', ')}`);
  if (problems.length > 0) throw new Error(problems.join('\n'));
}

describe('action.yml input usage (Issue #1091)', () => {
  it('every input reaches a consumer or is explicitly reserved', () => {
    const declared = parseActionYmlInputs(fs.readFileSync(actionYmlPath, 'utf8'));
    const source = fs.readFileSync(path.join(repoRoot, 'src', 'index.ts'), 'utf8');
    expect(() => assertInputsConsumed(declared, source, RESERVED_INPUTS)).not.toThrow();
  });

  it('follows variables, inline reads and forwarding helpers', () => {
    const source = `
      const a = core.getInput('alpha'); use(a);
      use(core.getInput('beta'));
      const read = (name: string) => core.getInput(name);
      const g = read('gamma'); use({ g });`;
    expect([...findConsumedInputs(source)].sort()).toEqual(['alpha', 'beta', 'gamma']);
  });

  it('fails when an input is never read', () => {
    expect(() => assertInputsConsumed(['ghost'], '', [])).toThrow(/never consumed: ghost/);
  });

  it('fails when an input is read but unused or only logged', () => {
    const source = `
      const a = core.getInput('alpha');
      const b = core.getInput('beta'); logger.debug('x', { b });`;
    expect(() => assertInputsConsumed(['alpha', 'beta'], source, [])).toThrow(/never consumed: alpha, beta/);
  });

  it('fails when a reserved input has been wired or removed', () => {
    const source = `use(core.getInput('alpha'));`;
    expect(() => assertInputsConsumed(['alpha'], source, ['alpha', 'gone'])).toThrow(/Stale.*alpha, gone/);
  });

  it.each(['dashboard_webhook_url', 'use_plugin_runner'])('documents %s in README and USAGE (Issue #1092)', (name) => {
    for (const file of ['README.md', 'docs/USAGE.md']) {
      expect(fs.readFileSync(path.join(repoRoot, file), 'utf8')).toContain(`| \`${name}\` |`);
    }
  });
});
