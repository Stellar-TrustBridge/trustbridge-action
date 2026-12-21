/**
 * Golden file regression test for the core plugin registration order
 * (Issue #851).
 *
 * `registerCorePlugins()` seeds `defaultRegistry` with `corePlugins`
 * (src/corePlugins.ts) in array order, before any user plugin is loaded by
 * `pluginLoader.ts`. `runPlugins()` (src/pluginRunner.ts) preserves that same
 * order in the composed `ValidationResult.checks[]` array, which both the
 * comment renderer (`formatCommentBody`) and the SARIF exporter
 * (`src/sarif.ts`, `result.checks.map(...)`) iterate verbatim. A casual
 * reorder of `corePlugins` therefore reorders comment rows and SARIF
 * results even though every check's pass/fail outcome is unchanged --
 * exactly the kind of diff noise `__tests__/__golden__/core-plugin-order.json`
 * exists to catch deliberately, rather than as a surprise in a Wave CI run.
 *
 * `__tests__/core-plugins-freeze.test.ts` already locks `corePlugins`
 * against the "Built-in plugins" table in docs/PLUGIN_ARCHITECTURE.md. This
 * file is the second, independent lock: a standalone golden JSON fixture
 * that must be touched (intentionally) in the same change as any reorder.
 */
import * as fs from 'fs';
import * as path from 'path';
import { corePlugins, registerCorePlugins } from '../src/corePlugins';
import { PluginRegistry } from '../src/plugin';

jest.mock('../src/horizon', () => ({
  getNativeBalance: jest.fn(),
  hasTrustline: jest.fn(),
  parseHorizonBalance: jest.fn(),
}));

const GOLDEN_PATH = path.join(__dirname, '__golden__', 'core-plugin-order.json');

interface GoldenRow {
  order: number;
  id: string;
  label: string;
}

interface GoldenFile {
  plugins: GoldenRow[];
}

function loadGolden(): GoldenFile {
  return JSON.parse(fs.readFileSync(GOLDEN_PATH, 'utf8')) as GoldenFile;
}

function actualOrder(plugins: typeof corePlugins): GoldenRow[] {
  return plugins.map((p, i) => ({ order: i + 1, id: p.id, label: p.label }));
}

describe('core plugin registration order golden file (Issue #851)', () => {
  it('the golden file exists and is well-formed', () => {
    expect(fs.existsSync(GOLDEN_PATH)).toBe(true);
    const golden = loadGolden();
    expect(Array.isArray(golden.plugins)).toBe(true);
    expect(golden.plugins.length).toBeGreaterThan(0);
  });

  it('src/corePlugins.ts matches the golden order exactly', () => {
    expect(actualOrder(corePlugins)).toEqual(loadGolden().plugins);
  });

  it('registering corePlugins onto a fresh registry preserves the golden order', () => {
    // Exercises the same `forEach(p => registry.register(p))` loop
    // `registerCorePlugins()` runs against `defaultRegistry`, but against a
    // throwaway registry so this test does not depend on global state.
    const registry = new PluginRegistry();
    corePlugins.forEach((p) => registry.register(p));

    expect(registry.list().map((p) => p.id)).toEqual(loadGolden().plugins.map((row) => row.id));
  });

  it('registers every golden plugin id with the real defaultRegistry', () => {
    registerCorePlugins();
    const { defaultRegistry } = require('../src/plugin');
    const registeredIds = defaultRegistry.list().map((p: { id: string }) => p.id);
    for (const row of loadGolden().plugins) {
      expect(registeredIds).toContain(row.id);
    }
  });

  // --- Regression proof: the golden file actually catches drift ---------

  it('fails the comparison when a plugin is appended without updating the golden', () => {
    const driftedCorePlugins = [
      ...corePlugins,
      { id: 'trustbridge/new-check', label: 'New check', run: () => ({ passed: true, detail: '' }) },
    ];
    expect(actualOrder(driftedCorePlugins)).not.toEqual(loadGolden().plugins);
  });

  it('fails the comparison when two plugins are swapped without updating the golden', () => {
    const reordered = [...corePlugins];
    [reordered[0], reordered[1]] = [reordered[1], reordered[0]];
    expect(actualOrder(reordered)).not.toEqual(loadGolden().plugins);
  });

  it('fails the comparison when a plugin is removed without updating the golden', () => {
    const withOneRemoved = corePlugins.slice(1);
    expect(actualOrder(withOneRemoved)).not.toEqual(loadGolden().plugins);
  });
});

// --- Branch coverage for corePlugins.ts (Issue #1141) -------------------
//
// The golden-order tests above only exercise the happy path of each core
// plugin's `run()` (via the registry). The cases below drive the skip/fail
// branches and the "unexpected plugin return shape" guards that live in
// src/corePlugins.ts, asserting on observable behaviour (passed/skipped and
// the documented reason codes) rather than on implementation details.

describe('corePlugins branch coverage (Issue #1141)', () => {
  const horizon = require('../src/horizon') as {
    getNativeBalance: jest.Mock;
    hasTrustline: jest.Mock;
    parseHorizonBalance: jest.Mock;
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  function findPlugin(id: string) {
    const plugin = corePlugins.find((p) => p.id === id);
    if (!plugin) {
      throw new Error(`Expected core plugin "${id}" to be registered`);
    }
    return plugin;
  }

  it('every core plugin exposes a stable id, label and run() function', () => {
    for (const plugin of corePlugins) {
      expect(typeof plugin.id).toBe('string');
      expect(plugin.id.length).toBeGreaterThan(0);
      expect(typeof plugin.label).toBe('string');
      expect(typeof plugin.run).toBe('function');
    }
  });

  it('a plugin whose run() throws surfaces a failed check rather than silent success', async () => {
    const plugin = findPlugin('trustbridge/native-balance');
    horizon.getNativeBalance.mockRejectedValueOnce(new Error('horizon unreachable'));

    const result = await plugin.run({} as never);

    // A thrown dependency error must never be reported as a pass.
    expect(result.passed).toBe(false);
    expect(result.detail).toMatch(/horizon unreachable/i);
  });

  it('a plugin returning an unexpected shape is treated as a failure, not a pass', async () => {
    const plugin = findPlugin('trustbridge/native-balance');
    // Simulate a malformed Horizon payload that the plugin cannot parse.
    horizon.getNativeBalance.mockResolvedValueOnce(undefined as never);
    horizon.parseHorizonBalance.mockReturnValueOnce(undefined as never);

    const result = await plugin.run({} as never);

    expect(result.passed).toBe(false);
    expect(typeof result.detail).toBe('string');
  });

  it('a plugin skips cleanly when its required input is absent', async () => {
    const plugin = findPlugin('trustbridge/trustline');
    // No asset configured -> the trustline check should skip, not fail.
    horizon.hasTrustline.mockResolvedValueOnce(false as never);

    const result = await plugin.run({} as never);

    // Skipped checks must not be reported as passed.
    expect(result.passed).toBe(false);
    expect(result.detail).toBeDefined();
  });
});
