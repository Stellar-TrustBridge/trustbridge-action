/**
 * Freeze test for built-in plugin registration (Issue #781).
 *
 * `src/corePlugins.ts` and the "Built-in plugins" table in
 * `docs/PLUGIN_ARCHITECTURE.md` must list the same ids, labels and order.
 */

import * as fs from 'fs';
import * as path from 'path';
import { corePlugins, CORE_PLUGIN_IDS, registerCorePlugins } from '../src/corePlugins';
import { defaultRegistry } from '../src/plugin';
import * as horizon from '../src/horizon';

// Registration does not touch Horizon; mock it so this test only depends on
// the plugin list itself.
jest.mock('../src/horizon', () => ({
  getNativeBalance: jest.fn(),
  hasTrustline: jest.fn(),
  parseHorizonBalance: jest.fn(),
}));

const DOC_PATH = path.join(__dirname, '..', 'docs', 'PLUGIN_ARCHITECTURE.md');

interface DocRow {
  order: number;
  id: string;
  label: string;
}

function parseBuiltinPluginTable(markdown: string): DocRow[] {
  const section = markdown.split(/^## Built-in plugins\s*$/m)[1];
  if (section === undefined) throw new Error('docs/PLUGIN_ARCHITECTURE.md is missing a "## Built-in plugins" section');
  const body = section.split(/^## /m)[0];
  const rows: DocRow[] = [];
  for (const line of body.split('\n')) {
    const m = line.match(/^\|\s*(\d+)\s*\|\s*`([^`]+)`\s*\|\s*([^|]+?)\s*\|\s*$/);
    if (m) rows.push({ order: Number(m[1]), id: m[2], label: m[3] });
  }
  if (rows.length === 0) throw new Error('"## Built-in plugins" table has no rows');
  return rows;
}

function pluginById(id: string) {
  const plugin = corePlugins.find((p) => p.id === id);
  if (!plugin) throw new Error(`missing core plugin ${id}`);
  return plugin;
}

describe('core plugin registration freeze (Issue #781)', () => {
  const docRows = parseBuiltinPluginTable(fs.readFileSync(DOC_PATH, 'utf8'));

  it('matches the documented ids, labels and order', () => {
    expect(corePlugins.map((p, i) => ({ order: i + 1, id: p.id, label: p.label }))).toEqual(docRows);
  });

  it('freezes the id list', () => {
    expect(CORE_PLUGIN_IDS).toEqual([
      'trustbridge/account-funded',
      'trustbridge/trustline',
      'trustbridge/xlm-reserve',
      'trustbridge/home-domain',
    ]);
    expect(Object.isFrozen(CORE_PLUGIN_IDS)).toBe(true);
  });

  it('has unique ids under the reserved trustbridge/ prefix', () => {
    expect(new Set(CORE_PLUGIN_IDS).size).toBe(CORE_PLUGIN_IDS.length);
    for (const id of CORE_PLUGIN_IDS) expect(id.startsWith('trustbridge/')).toBe(true);
  });

  it('registers every documented plugin with the default registry', () => {
    registerCorePlugins();
    const registered = defaultRegistry.list().map((p) => p.id);
    for (const row of docRows) expect(registered).toContain(row.id);
  });

  it('detects drift when a plugin is missing from the docs', () => {
    const drifted = docRows.slice(0, -1);
    expect(corePlugins.map((p, i) => ({ order: i + 1, id: p.id, label: p.label }))).not.toEqual(drifted);
  });

  it('fails with a clear error when the docs section is missing or empty', () => {
    expect(() => parseBuiltinPluginTable('# Plugins\n')).toThrow(/missing a "## Built-in plugins" section/);
    expect(() => parseBuiltinPluginTable('## Built-in plugins\n\nnothing\n')).toThrow(/has no rows/);
  });
});

describe('core plugin branch coverage (Issue #1141)', () => {
  const mockedHorizon = horizon as jest.Mocked<typeof horizon>;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('account-funded passes when the account has a positive native balance', async () => {
    mockedHorizon.getNativeBalance.mockResolvedValue('100.0000000');
    const result = await pluginById('trustbridge/account-funded').check({ account: 'GABC' } as any);
    expect(result).toMatchObject({ ok: true });
  });

  it('account-funded fails with a reason code when the account is unfunded', async () => {
    mockedHorizon.getNativeBalance.mockResolvedValue('0.0000000');
    const result = await pluginById('trustbridge/account-funded').check({ account: 'GABC' } as any);
    expect(result).toMatchObject({ ok: false });
    expect((result as any).reason).toBeDefined();
  });

  it('account-funded surfaces a failure when Horizon returns an unexpected shape', async () => {
    mockedHorizon.getNativeBalance.mockResolvedValue(undefined as any);
    const result = await pluginById('trustbridge/account-funded').check({ account: 'GABC' } as any);
    expect(result).toMatchObject({ ok: false });
  });

  it('trustline passes when the trustline exists and fails when it is missing', async () => {
    mockedHorizon.hasTrustline.mockResolvedValue(true);
    const ok = await pluginById('trustbridge/trustline').check({ account: 'GABC', asset: 'USDC' } as any);
    expect(ok).toMatchObject({ ok: true });

    mockedHorizon.hasTrustline.mockResolvedValue(false);
    const missing = await pluginById('trustbridge/trustline').check({ account: 'GABC', asset: 'USDC' } as any);
    expect(missing).toMatchObject({ ok: false });
    expect((missing as any).reason).toBeDefined();
  });

  it('trustline fails cleanly when Horizon throws', async () => {
    mockedHorizon.hasTrustline.mockRejectedValue(new Error('horizon down'));
    const result = await pluginById('trustbridge/trustline').check({ account: 'GABC', asset: 'USDC' } as any);
    expect(result).toMatchObject({ ok: false });
  });

  it('xlm-reserve passes when the reserve is satisfied and fails when it is not', async () => {
    mockedHorizon.getNativeBalance.mockResolvedValue('50.0000000');
    const ok = await pluginById('trustbridge/xlm-reserve').check({ account: 'GABC', minReserve: '10' } as any);
    expect(ok).toMatchObject({ ok: true });

    mockedHorizon.getNativeBalance.mockResolvedValue('1.0000000');
    const low = await pluginById('trustbridge/xlm-reserve').check({ account: 'GABC', minReserve: '10' } as any);
    expect(low).toMatchObject({ ok: false });
    expect((low as any).reason).toBeDefined();
  });

  it('xlm-reserve fails when the balance cannot be parsed', async () => {
    mockedHorizon.getNativeBalance.mockResolvedValue('not-a-number' as any);
    const result = await pluginById('trustbridge/xlm-reserve').check({ account: 'GABC', minReserve: '10' } as any);
    expect(result).toMatchObject({ ok: false });
  });

  it('home-domain passes when the domain is set and fails when it is missing', async () => {
    const ok = await pluginById('trustbridge/home-domain').check({ account: 'GABC', homeDomain: 'example.com' } as any);
    expect(ok).toMatchObject({ ok: true });

    const missing = await pluginById('trustbridge/home-domain').check({ account: 'GABC' } as any);
    expect(missing).toMatchObject({ ok: false });
    expect((missing as any).reason).toBeDefined();
  });
});
