/**
 * Issue #927: unknown-key handling in strict mode.
 * Issue #1158: branch coverage for strict mode, unknown keys, YAML vs JSON,
 * and precedence against action inputs.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  findUnknownConfigKeys,
  readTrustbridgeConfig,
  readTrustbridgeConfigs,
  suggestConfigKey,
} from '../src/configReader';

let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-strict-'));
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function write(rel: string, content: string): void {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), content);
}

describe('configReader strict mode (Issue #927)', () => {
  it('accepts a config with only known keys in strict mode', () => {
    write('.trustbridge.yml', 'asset_code: USDC\nfail_on_missing: true\n');
    const result = readTrustbridgeConfig('.trustbridge.yml', root, { strict: true });
    expect(result.validation.valid).toBe(true);
    expect(result.config).toEqual({ asset_code: 'USDC', fail_on_missing: true });
  });

  it('rejects a typo with a did-you-mean hint in strict mode', () => {
    write('.trustbridge.yml', 'asset_code: USDC\nmin_xlm_reserv: "2"\n');
    const result = readTrustbridgeConfig('.trustbridge.yml', root, { strict: true });
    expect(result.validation.valid).toBe(false);
    expect(result.config).toBeNull();
    expect(result.validation.errors.join('\n')).toContain(
      'Unknown trustbridge config key "min_xlm_reserv" (did you mean "min_xlm_reserve"?)',
    );
  });

  it('rejects completely unknown keys without a suggestion', () => {
    expect(findUnknownConfigKeys({ zzzzzzzzzz: 1 })[0]).not.toContain('did you mean');
    expect(suggestConfigKey('asset-code')).toBe('asset_code');
  });

  it('keeps lenient mode unchanged: unknown keys are ignored', () => {
    write('.trustbridge.yml', 'asset_code: USDC\nmin_xlm_reserv: "2"\n');
    const result = readTrustbridgeConfig('.trustbridge.yml', root);
    expect(result.validation.valid).toBe(true);
    expect(result.validation.errors).toEqual([]);
    expect(result.config).toEqual({ asset_code: 'USDC' });
  });

  it('applies strict mode to both org and repo configs', () => {
    write('.github/trustbridge.yml', 'asset_cod: USDC\n');
    write('.trustbridge.yml', 'asset_code: USDC\n');
    const result = readTrustbridgeConfigs(undefined, root, { strict: true });
    expect(result.validation.valid).toBe(false);
    expect(result.validation.errors.join('\n')).toContain('"asset_cod"');
  });
});

describe('configReader branch coverage (Issue #1158)', () => {
  it('reads a JSON config file the same as YAML', () => {
    write('.trustbridge.json', JSON.stringify({ asset_code: 'USDC', fail_on_missing: true }));
    const result = readTrustbridgeConfig('.trustbridge.json', root, { strict: true });
    expect(result.validation.valid).toBe(true);
    expect(result.config).toEqual({ asset_code: 'USDC', fail_on_missing: true });
  });

  it('rejects unknown keys in a JSON config under strict mode', () => {
    write('.trustbridge.json', JSON.stringify({ asset_code: 'USDC', bogus_key: 1 }));
    const result = readTrustbridgeConfig('.trustbridge.json', root, { strict: true });
    expect(result.validation.valid).toBe(false);
    expect(result.config).toBeNull();
    expect(result.validation.errors.join('\n')).toContain('"bogus_key"');
  });

  it('returns a null config and no errors when the file is missing', () => {
    const result = readTrustbridgeConfig('.trustbridge.yml', root, { strict: true });
    expect(result.config).toBeNull();
    expect(result.validation.valid).toBe(true);
    expect(result.validation.errors).toEqual([]);
  });

  it('reports a validation error for malformed YAML', () => {
    write('.trustbridge.yml', 'asset_code: [unterminated\n');
    const result = readTrustbridgeConfig('.trustbridge.yml', root, { strict: true });
    expect(result.validation.valid).toBe(false);
    expect(result.config).toBeNull();
    expect(result.validation.errors.length).toBeGreaterThan(0);
  });

  it('reports a validation error for malformed JSON', () => {
    write('.trustbridge.json', '{ "asset_code": ');
    const result = readTrustbridgeConfig('.trustbridge.json', root, { strict: true });
    expect(result.validation.valid).toBe(false);
    expect(result.config).toBeNull();
    expect(result.validation.errors.length).toBeGreaterThan(0);
  });

  it('lets repo config override org config values', () => {
    write('.github/trustbridge.yml', 'asset_code: USDC\nfail_on_missing: true\n');
    write('.trustbridge.yml', 'asset_code: XLM\n');
    const result = readTrustbridgeConfigs(undefined, root, { strict: true });
    expect(result.validation.valid).toBe(true);
    expect(result.config).toEqual({ asset_code: 'XLM', fail_on_missing: true });
  });

  it('returns an empty config when neither org nor repo config exists', () => {
    const result = readTrustbridgeConfigs(undefined, root, { strict: true });
    expect(result.validation.valid).toBe(true);
    expect(result.config).toEqual({});
  });

  it('gives action inputs precedence over config file values', () => {
    write('.trustbridge.yml', 'asset_code: USDC\n');
    const result = readTrustbridgeConfig('.trustbridge.yml', root, {
      strict: true,
      inputs: { asset_code: 'XLM' },
    });
    expect(result.validation.valid).toBe(true);
    expect(result.config).toEqual({ asset_code: 'XLM' });
  });

  it('does not let action inputs mask unknown keys in strict mode', () => {
    write('.trustbridge.yml', 'asset_code: USDC\nmin_xlm_reserv: "2"\n');
    const result = readTrustbridgeConfig('.trustbridge.yml', root, {
      strict: true,
      inputs: { asset_code: 'XLM' },
    });
    expect(result.validation.valid).toBe(false);
    expect(result.config).toBeNull();
    expect(result.validation.errors.join('\n')).toContain('"min_xlm_reserv"');
  });
});
