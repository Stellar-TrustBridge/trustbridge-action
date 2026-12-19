/**
 * action.yml ↔ schemas/action-inputs.schema.json sync tests.
 *
 * CI fails when:
 *  1. An input in action.yml has no matching property in the schema.
 *  2. A property in the schema has no matching input in action.yml.
 *  3. A `required: true` action.yml input is absent from schema `required[]`.
 *  4. A `required: false` action.yml input is incorrectly in schema `required[]`.
 *  5. An action.yml default is missing from or differs from the schema.
 *  6. Schema input types/defaults are not strings.
 *  7. The schema itself is not valid parseable JSON.
 *
 * The tests use Node's built-in `fs` module and a lightweight hand-rolled
 * YAML input extractor — no yaml-parser runtime dependency needed because
 * action.yml has a predictable, stable structure (top-level `inputs:` map
 * with string-keyed entries).
 *
 * Intentional mismatch detection is also exercised: the test suite includes
 * cases that construct a tampered schema/action snapshot and asserts that
 * the sync logic would catch the drift.
 */

import * as fs from 'fs';
import * as path from 'path';

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

const REPO_ROOT = path.resolve(__dirname, '..');
const ACTION_YML_PATH = path.join(REPO_ROOT, 'action.yml');
const SCHEMA_PATH = path.join(REPO_ROOT, 'schemas', 'action-inputs.schema.json');

interface ActionInputMetadata {
  required: boolean;
  hasDefault: boolean;
  default?: string;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Parse `action.yml` without a YAML library by scanning for the `inputs:`
 * section and collecting every top-level input key.
 *
 * The parser is intentionally narrow — it only needs to handle the specific
 * structure of this action.yml file:
 *
 *   inputs:
 *     some_input:          ← 2-space indented key under `inputs:`
 *       description: ...
 *       required: false    ← optional; absence means false
 *       default: '...'
 *
 * Returns a map of input names with their required flags and defaults.
 */
function parseActionYmlInputs(yamlText: string): Map<string, ActionInputMetadata> {
  const inputs = new Map<string, ActionInputMetadata>();
  const lines = yamlText.split('\n');

  let inInputsSection = false;
  let currentInputName: string | null = null;
  let currentRequired = false;
  let currentHasDefault = false;
  let currentDefault: string | undefined;

  const saveCurrentInput = (): void => {
    if (currentInputName !== null) {
      inputs.set(currentInputName, {
        required: currentRequired,
        hasDefault: currentHasDefault,
        ...(currentHasDefault ? { default: currentDefault } : {}),
      });
    }
  };

  for (const raw of lines) {
    const line = raw.trimEnd();

    // Detect top-level `inputs:` section start
    if (/^inputs:\s*$/.test(line)) {
      inInputsSection = true;
      continue;
    }

    // A new top-level section (no indent) ends the inputs block
    if (inInputsSection && /^[a-zA-Z_]/.test(line) && !/^\s/.test(line)) {
      saveCurrentInput();
      inInputsSection = false;
      currentInputName = null;
      continue;
    }

    if (!inInputsSection) continue;

    // Skip comment-only lines
    if (/^\s*#/.test(line)) continue;

    // 2-space indented key directly under `inputs:` → input name
    const inputMatch = line.match(/^  ([a-zA-Z_][a-zA-Z0-9_]*):\s*$/);
    if (inputMatch) {
      saveCurrentInput();
      currentInputName = inputMatch[1]!;
      currentRequired = false; // default: not required
      currentHasDefault = false;
      currentDefault = undefined;
      continue;
    }

    // 4-space indented `required: true/false`
    const requiredMatch = line.match(/^    required:\s*(true|false)\s*$/);
    if (requiredMatch && currentInputName !== null) {
      currentRequired = requiredMatch[1] === 'true';
      continue;
    }

    const defaultMatch = line.match(/^    default:\s*(.*?)\s*$/);
    if (defaultMatch && currentInputName !== null) {
      currentHasDefault = true;
      currentDefault = parseYamlString(defaultMatch[1]!);
    }
  }

  // Flush last input
  saveCurrentInput();

  return inputs;
}

function parseYamlString(value: string): string {
  if (value.startsWith('"') && value.endsWith('"')) {
    return JSON.parse(value) as string;
  }
  if (value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1).replace(/''/g, "'");
  }
  return value;
}

/**
 * Load and parse the JSON schema. Returns the parsed object or throws on
 * invalid JSON.
 */
function loadSchema(schemaPath: string): {
  properties: Record<string, { type: string; description?: string; default?: unknown }>;
  required?: string[];
  additionalProperties?: boolean;
} {
  const raw = fs.readFileSync(schemaPath, 'utf8');
  return JSON.parse(raw) as {
    properties: Record<string, { type: string; description?: string }>;
    required?: string[];
    additionalProperties?: boolean;
  };
}

/**
 * Find inputs present in action.yml but missing from schema properties.
 */
function findInputsMissingFromSchema(
  actionInputs: Map<string, ActionInputMetadata>,
  schemaProperties: Record<string, unknown>,
): string[] {
  const missing: string[] = [];
  for (const name of actionInputs.keys()) {
    if (!(name in schemaProperties)) {
      missing.push(name);
    }
  }
  return missing;
}

/**
 * Find schema properties that have no corresponding action.yml input.
 * (Schema drift — property added to schema but not to action.yml.)
 */
function findSchemaPropertiesNotInAction(
  actionInputs: Map<string, ActionInputMetadata>,
  schemaProperties: Record<string, unknown>,
): string[] {
  const orphaned: string[] = [];
  for (const name of Object.keys(schemaProperties)) {
    if (!actionInputs.has(name)) {
      orphaned.push(name);
    }
  }
  return orphaned;
}

/**
 * Find action.yml `required: true` inputs absent from schema `required[]`.
 */
function findRequiredInputsMissingFromSchemaRequired(
  actionInputs: Map<string, ActionInputMetadata>,
  schemaRequired: string[],
): string[] {
  const missing: string[] = [];
  for (const [name, meta] of actionInputs.entries()) {
    if (meta.required && !schemaRequired.includes(name)) {
      missing.push(name);
    }
  }
  return missing;
}

/**
 * Find schema `required[]` entries that are NOT `required: true` in action.yml.
 */
function findSchemaRequiredNotRequiredInAction(
  actionInputs: Map<string, ActionInputMetadata>,
  schemaRequired: string[],
): string[] {
  return schemaRequired.filter((name) => {
    const meta = actionInputs.get(name);
    return meta === undefined || !meta.required;
  });
}

function findDefaultMismatches(
  actionInputs: Map<string, ActionInputMetadata>,
  schemaProperties: Record<string, { default?: unknown }>,
): string[] {
  return [...actionInputs.entries()]
    .filter(([name, input]) => {
      const schemaProperty = schemaProperties[name];
      if (!schemaProperty) return false;

      const schemaHasDefault = Object.prototype.hasOwnProperty.call(schemaProperty, 'default');
      return input.hasDefault !== schemaHasDefault ||
        (input.hasDefault && schemaProperty.default !== input.default);
    })
    .map(([name]) => name);
}

// ---------------------------------------------------------------------------
// Main test suite
// ---------------------------------------------------------------------------

describe('action.yml ↔ schemas/action-inputs.schema.json sync', () => {

  let actionInputs: Map<string, ActionInputMetadata>;
  let schema: ReturnType<typeof loadSchema>;

  beforeAll(() => {
    const yamlText = fs.readFileSync(ACTION_YML_PATH, 'utf8');
    actionInputs = parseActionYmlInputs(yamlText);
    schema = loadSchema(SCHEMA_PATH);
  });

  // ── 1. Schema file exists and is valid JSON ───────────────────────────────

  it('schema file exists at schemas/action-inputs.schema.json', () => {
    expect(fs.existsSync(SCHEMA_PATH)).toBe(true);
  });

  it('schema file is valid JSON', () => {
    expect(() => loadSchema(SCHEMA_PATH)).not.toThrow();
  });

  it('schema properties contain no duplicate JSON keys', () => {
    const schemaText = fs.readFileSync(SCHEMA_PATH, 'utf8');
    const propertyNames = [...schemaText.matchAll(/^    "([^"]+)":\s*\{/gm)]
      .map((match) => match[1]!);

    expect(propertyNames.filter((name) => name === 'comment_mode')).toHaveLength(1);
    expect(propertyNames.filter((name) => name === 'posting_mode')).toHaveLength(1);
    expect(new Set(propertyNames).size).toBe(propertyNames.length);
  });

  it('keeps comment_mode for threading and posting_mode aligned with action.yml', () => {
    const schemaText = fs.readFileSync(SCHEMA_PATH, 'utf8');
    const parsed = JSON.parse(schemaText) as {
      properties: Record<string, { default?: string; enum?: string[] }>;
    };

    expect(parsed.properties.comment_mode).toMatchObject({
      default: 'sticky',
      enum: ['sticky', 'new', 'reply'],
    });
    expect(parsed.properties.posting_mode).toMatchObject({
      default: '',
      enum: ['post', 'dry-run', 'off'],
    });
  });

  it('schema has a "properties" object', () => {
    expect(schema.properties).toBeDefined();
    expect(typeof schema.properties).toBe('object');
  });

  it('schema has additionalProperties: false (no undeclared inputs slip through)', () => {
    expect(schema.additionalProperties).toBe(false);
  });

  // ── 2. action.yml parser sanity ───────────────────────────────────────────

  it('parses at least 10 inputs from action.yml', () => {
    expect(actionInputs.size).toBeGreaterThanOrEqual(10);
  });

  it('finds github_token as required:false in action.yml (optional when github_app_token is supplied)', () => {
    expect(actionInputs.get('github_token')?.required).toBe(false);
    expect(actionInputs.get('github_app_token')?.required).toBe(false);
  });

  it('finds fail_on_missing as required:false in action.yml', () => {
    expect(actionInputs.get('fail_on_missing')?.required).toBe(false);
  });

  it('finds check_ledger_freshness in action.yml', () => {
    expect(actionInputs.has('check_ledger_freshness')).toBe(true);
  });

  it('finds home_domain_check_enabled in action.yml', () => {
    expect(actionInputs.has('home_domain_check_enabled')).toBe(true);
  });

  it('finds use_check_runs in action.yml as optional input', () => {
    expect(actionInputs.has('use_check_runs')).toBe(true);
    expect(actionInputs.get('use_check_runs')?.required).toBe(false);
  });

  it('finds posting_mode and comment_mode in action.yml as separate inputs', () => {
    expect(actionInputs.has('posting_mode')).toBe(true);
    expect(actionInputs.has('comment_mode')).toBe(true);
  });

  // ── 3. Every action.yml input appears in the schema ───────────────────────

  it('every action.yml input has a matching schema property', () => {
    const missing = findInputsMissingFromSchema(actionInputs, schema.properties);
    expect(missing).toEqual([]);
  });

  // ── 4. No schema properties are orphaned (not in action.yml) ─────────────

  it('every schema property maps to an action.yml input', () => {
    const orphaned = findSchemaPropertiesNotInAction(actionInputs, schema.properties);
    expect(orphaned).toEqual([]);
  });

  // ── 5. required[] alignment ───────────────────────────────────────────────

  it('every action.yml required:true input appears in schema required[]', () => {
    const schemaRequired = schema.required ?? [];
    const missing = findRequiredInputsMissingFromSchemaRequired(actionInputs, schemaRequired);
    expect(missing).toEqual([]);
  });

  it('no schema required[] entry is optional in action.yml', () => {
    const schemaRequired = schema.required ?? [];
    const wronglyRequired = findSchemaRequiredNotRequiredInAction(actionInputs, schemaRequired);
    expect(wronglyRequired).toEqual([]);
  });

  // ── 6. All schema properties have type: "string" ─────────────────────────
  //
  // GitHub Actions passes ALL inputs as strings at runtime regardless of
  // their logical meaning. The schema should reflect this so integrator
  // tooling does not reject numeric/boolean literal values.

  it('all schema properties have type: "string"', () => {
    const nonString = Object.entries(schema.properties)
      .filter(([, prop]) => (prop as { type: string }).type !== 'string')
      .map(([name]) => name);
    expect(nonString).toEqual([]);
  });

  it('all schema defaults are strings', () => {
    const nonStringDefaults = Object.entries(schema.properties)
      .filter(([, prop]) => Object.prototype.hasOwnProperty.call(prop, 'default') &&
        typeof prop.default !== 'string')
      .map(([name]) => name);
    expect(nonStringDefaults).toEqual([]);
  });

  it('every action.yml default matches the schema default', () => {
    const mismatches = findDefaultMismatches(actionInputs, schema.properties);
    expect(mismatches).toEqual([]);
  });

  // ── 7. Well-known inputs have correct defaults ────────────────────────────

  it('github_token has no default (auth token supplied via github_token or github_app_token)', () => {
    const prop = schema.properties['github_token'] as { default?: string };
    expect(prop.default).toBeUndefined();
  });

  it('fail_on_missing default is "true"', () => {
    const prop = schema.properties['fail_on_missing'] as { default?: string };
    expect(prop.default).toBe('true');
  });

  it('horizon_url default is "https://horizon.stellar.org"', () => {
    const prop = schema.properties['horizon_url'] as { default?: string };
    expect(prop.default).toBe('https://horizon.stellar.org');
  });

  it('check_ledger_freshness default is "false"', () => {
    const prop = schema.properties['check_ledger_freshness'] as { default?: string };
    expect(prop.default).toBe('false');
  });

  it('home_domain_check_mode default is "warn"', () => {
    const prop = schema.properties['home_domain_check_mode'] as { default?: string };
    expect(prop.default).toBe('warn');
  });

  it('max_ledger_lag_seconds default is "60"', () => {
    const prop = schema.properties['max_ledger_lag_seconds'] as { default?: string };
    expect(prop.default).toBe('60');
  });

  // ── 8. Intentional mismatch detection ────────────────────────────────────
  //
  // These tests simulate a developer adding an input to action.yml without
  // updating the schema, or vice-versa, and verify the helpers catch it.

  describe('mismatch detection — helpers catch drift correctly', () => {

    it('detects an input in action.yml missing from schema', () => {
      const fakeInputs = new Map(actionInputs);
      fakeInputs.set('new_undocumented_input', { required: false, hasDefault: false });

      const missing = findInputsMissingFromSchema(fakeInputs, schema.properties);
      expect(missing).toContain('new_undocumented_input');
    });

    it('detects a schema property with no matching action.yml input', () => {
      const fakeProperties = {
        ...schema.properties,
        orphaned_schema_property: { type: 'string', description: 'stale' },
      };

      const orphaned = findSchemaPropertiesNotInAction(actionInputs, fakeProperties);
      expect(orphaned).toContain('orphaned_schema_property');
    });

    it('detects a required:true input missing from schema required[]', () => {
      const syntheticInputs = new Map(actionInputs);
      syntheticInputs.set('synthetic_required_input', { required: true, hasDefault: false });
      const missing = findRequiredInputsMissingFromSchemaRequired(
        syntheticInputs,
        [], // empty schema required — synthetic_required_input should be flagged
      );
      expect(missing).toContain('synthetic_required_input');
    });

    it('detects a schema required[] entry that is optional in action.yml', () => {
      const wronglyRequired = findSchemaRequiredNotRequiredInAction(
        actionInputs,
        ['fail_on_missing'], // fail_on_missing is required:false in action.yml
      );
      expect(wronglyRequired).toContain('fail_on_missing');
    });

    it('detects a schema default that differs from action.yml', () => {
      const fakeProperties = {
        ...schema.properties,
        horizon_url: { ...schema.properties.horizon_url!, default: 'https://example.com' },
      };

      expect(findDefaultMismatches(actionInputs, fakeProperties)).toContain('horizon_url');
    });

    it('detects multiple simultaneous drifts', () => {
      const fakeInputs = new Map(actionInputs);
      fakeInputs.set('input_a', { required: false, hasDefault: false });
      fakeInputs.set('input_b', { required: true, hasDefault: false });

      const fakeProperties = { ...schema.properties };
      // input_a and input_b are missing from schema
      const missingFromSchema = findInputsMissingFromSchema(fakeInputs, fakeProperties);
      expect(missingFromSchema).toContain('input_a');
      expect(missingFromSchema).toContain('input_b');
    });

    it('does NOT flag an input that is present in both action.yml and schema', () => {
      const missing = findInputsMissingFromSchema(actionInputs, schema.properties);
      expect(missing).not.toContain('github_token');
      expect(missing).not.toContain('horizon_url');
      expect(missing).not.toContain('check_ledger_freshness');
    });

  });

  // ── 9. Schema $id and $schema meta fields ────────────────────────────────

  it('schema has a $schema field pointing to JSON Schema draft-07', () => {
    const raw = JSON.parse(fs.readFileSync(SCHEMA_PATH, 'utf8')) as { $schema?: string };
    expect(raw.$schema).toBe('http://json-schema.org/draft-07/schema#');
  });

  it('schema has a $id field', () => {
    const raw = JSON.parse(fs.readFileSync(SCHEMA_PATH, 'utf8')) as { $id?: string };
    expect(typeof raw.$id).toBe('string');
    expect(raw.$id!.length).toBeGreaterThan(0);
  });

  // ── 10. Count parity ─────────────────────────────────────────────────────

  it('schema property count matches action.yml input count', () => {
    const actionCount = actionInputs.size;
    const schemaCount = Object.keys(schema.properties).length;
    expect(schemaCount).toBe(actionCount);
  });


// ---------------------------------------------------------------------------
// Issue #306 — Ghost-input detection
//
// "Ghost inputs" are core.getInput() calls in src/index.ts that read an
// input key that is NOT declared in action.yml `inputs:`.  A ghost input
// means the action silently reads a parameter that consumers cannot document,
// validate, or set via the standard action interface.
//
// This suite:
//  1. Extracts every `core.getInput('key')` literal from src/index.ts.
//  2. Compares the set against the parsed action.yml inputs.
//  3. Fails CI if any ghost inputs are found.
// ---------------------------------------------------------------------------

/**
 * Extract every string literal passed to `core.getInput(...)` in a
 * TypeScript source file.  Matches:
 *   core.getInput('foo')
 *   core.getInput("foo")
 *
 * Dynamic variable calls (core.getInput(varName)) are intentionally excluded.
 */
function extractGetInputKeys(sourceText: string): Set<string> {
  const keys = new Set<string>();
  // Matches both core.getInput('name') and the two-argument form
  // core.getInput('name', { required: true }).
  const pattern = /core\.getInput\(\s*['"]([^'"]+)['"]\s*(?:,|\))/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(sourceText)) !== null) {
    keys.add(match[1]!);
  }
  return keys;
}

describe('Issue #306 — Ghost-input detection: every core.getInput key must be declared in action.yml', () => {

  const INDEX_TS_PATH = path.join(REPO_ROOT, 'src', 'index.ts');

  let indexInputKeys: Set<string>;
  let actionInputsForGhost: Map<string, ActionInputMetadata>;

  beforeAll(() => {
    const indexSource = fs.readFileSync(INDEX_TS_PATH, 'utf8');
    indexInputKeys = extractGetInputKeys(indexSource);
    const yamlText = fs.readFileSync(ACTION_YML_PATH, 'utf8');
    actionInputsForGhost = parseActionYmlInputs(yamlText);
  });

  it('src/index.ts contains at least 20 core.getInput() calls (parser sanity)', () => {
    expect(indexInputKeys.size).toBeGreaterThanOrEqual(20);
  });

  it('action.yml has at least 20 declared inputs (parser sanity)', () => {
    expect(actionInputsForGhost.size).toBeGreaterThanOrEqual(20);
  });

  it('every core.getInput() key in src/index.ts is declared in action.yml inputs', () => {
    const ghostInputs = [...indexInputKeys].filter(
      (key) => !actionInputsForGhost.has(key),
    );

    if (ghostInputs.length > 0) {
      const list = ghostInputs.map((k) => `  - "${k}"`).join('\n');
      throw new Error(
        `Ghost inputs detected — the following core.getInput() keys are read in ` +
        `src/index.ts but are NOT declared in action.yml inputs:\n${list}\n\n` +
        `To fix: add each ghost input to action.yml with description, required, ` +
        `and default. Then add the matching property to ` +
        `schemas/action-inputs.schema.json.`,
      );
    }

    expect(ghostInputs).toHaveLength(0);
  });

  it('extractGetInputKeys helper correctly extracts single-quoted keys', () => {
    const sample = `
      const a = core.getInput('foo');
      const b = core.getInput('bar');
    `;
    const keys = extractGetInputKeys(sample);
    expect(keys.has('foo')).toBe(true);
    expect(keys.has('bar')).toBe(true);
    expect(keys.size).toBe(2);
  });

  it('extractGetInputKeys helper correctly extracts double-quoted keys', () => {
    const sample = `const a = core.getInput("baz");`;
    const keys = extractGetInputKeys(sample);
    expect(keys.has('baz')).toBe(true);
  });

  it('extractGetInputKeys ignores dynamic variable calls', () => {
    const sample = `
      const key = 'dynamic';
      const a = core.getInput(key);
      const b = core.getInput('literal');
    `;
    const keys = extractGetInputKeys(sample);
    expect(keys.has('literal')).toBe(true);
    expect(keys.size).toBe(1);
  });

  it('known inputs (github_token, horizon_url) appear in both action.yml and index.ts', () => {
    expect(indexInputKeys.has('github_token')).toBe(true);
    expect(indexInputKeys.has('horizon_url')).toBe(true);
    expect(actionInputsForGhost.has('github_token')).toBe(true);
    expect(actionInputsForGhost.has('horizon_url')).toBe(true);
  });

  it('new inputs declared in action.yml appear in the schema (drift guard)', () => {
    const schemaLocal = loadSchema(SCHEMA_PATH);
    const schemaProps = schemaLocal.properties;
    const driftedInputs = [...actionInputsForGhost.keys()].filter(
      (key) => !(key in schemaProps),
    );
    if (driftedInputs.length > 0) {
      const list = driftedInputs.map((k) => `  - "${k}"`).join('\n');
      throw new Error(
        `Schema drift detected — the following action.yml inputs are missing from ` +
        `schemas/action-inputs.schema.json:\n${list}\n\n` +
        `Add each entry to the schema "properties" object.`,
      );
    }
    expect(driftedInputs).toHaveLength(0);
  });

});
});
