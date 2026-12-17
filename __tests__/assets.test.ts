import {
  assertValidAssetCode,
  getCampaignPreset,
  MAINNET_USDC_ISSUER,
  normalizeAssetCode,
  normalizeAssetConfig,
  TESTNET_USDC_ISSUER,
  validateNetworkAssetCompatibility,
  parseAssetsJson,
  dedupeAssets,
  deriveAssetReasonCode,
  evaluateAssetReasonCodes,
  getAssetClawbackStatus,
  resolveIssuerAuthFlagVerdict,
  ISSUER_AUTH_FLAG_DECISION_TABLE,
} from '../src/assets';
import type { HorizonAccount } from '../src/horizon';

describe('asset config helpers', () => {
  it('normalizes asset code casing and whitespace', () => {
    expect(normalizeAssetCode(' usdc ')).toBe('USDC');
  });

  it('rejects unsupported asset code formats', () => {
    expect(() => assertValidAssetCode('this-code-is-too-long')).toThrow(/asset_code/);
  });

  it('normalizes full asset config', () => {
    const validIssuer = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
    expect(normalizeAssetConfig({ assetCode: ' eurc ', assetIssuer: ` ${validIssuer} ` })).toEqual({
      assetCode: 'EURC',
      assetIssuer: validIssuer,
    });
  });

  describe('campaign presets & network compatibility', () => {
    it('resolves testnet campaign preset defaults correctly', () => {
      const preset = getCampaignPreset('testnet');
      expect(preset).toBeDefined();
      expect(preset?.network).toBe('testnet');
      expect(preset?.horizonUrl).toBe('https://horizon-testnet.stellar.org');
      expect(preset?.assetIssuer).toBe(TESTNET_USDC_ISSUER);
    });

    it('rejects mainnet issuer on testnet Horizon', () => {
      expect(() =>
        validateNetworkAssetCompatibility(
          'https://horizon-testnet.stellar.org',
          'USDC',
          MAINNET_USDC_ISSUER,
        ),
      ).toThrow(/Incompatible network configuration/);
    });

    it('rejects testnet issuer on public mainnet Horizon', () => {
      expect(() =>
        validateNetworkAssetCompatibility(
          'https://horizon.stellar.org',
          'USDC',
          TESTNET_USDC_ISSUER,
        ),
      ).toThrow(/Incompatible network configuration/);
    });

    it('allows valid testnet preset configuration', () => {
      expect(() =>
        validateNetworkAssetCompatibility(
          'https://horizon-testnet.stellar.org',
          'USDC',
          TESTNET_USDC_ISSUER,
          'testnet',
        ),
      ).not.toThrow();
    });

    it('detects preset conflict when horizon_url mismatches preset network', () => {
      expect(() =>
        validateNetworkAssetCompatibility(
          'https://horizon.stellar.org',
          'USDC',
          TESTNET_USDC_ISSUER,
          'testnet',
        ),
      ).toThrow(/Preset conflict|Incompatible network/);
    });
  });
});

describe('parseAssetsJson', () => {
  it('parses a valid JSON array of assets', () => {
    const result = parseAssetsJson(
      '[{"code":"USDC","issuer":"GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN"}]',
    );
    expect(result).toEqual([
      { assetCode: 'USDC', assetIssuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN' },
    ]);
  });

  it('normalizes asset codes to uppercase', () => {
    const result = parseAssetsJson(
      '[{"code":" eurc ","issuer":"GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN"}]',
    );
    expect(result[0].assetCode).toBe('EURC');
  });

  it('parses multiple assets', () => {
    const result = parseAssetsJson(
      '[{"code":"USDC","issuer":"GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN"},{"code":"EURC","issuer":"GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF"}]',
    );
    expect(result).toHaveLength(2);
    expect(result[0].assetCode).toBe('USDC');
    expect(result[1].assetCode).toBe('EURC');
  });

  it('throws on invalid JSON', () => {
    expect(() => parseAssetsJson('not-json')).toThrow(/valid JSON array/);
  });

  it('throws when input is not an array', () => {
    expect(() => parseAssetsJson('{"code":"USDC","issuer":"GAAA"}')).toThrow(/JSON array/);
  });

  it('throws when an entry is missing code', () => {
    expect(() => parseAssetsJson('[{"issuer":"GAAA"}]')).toThrow(/"code"/);
  });

  it('throws when an entry is missing issuer', () => {
    expect(() => parseAssetsJson('[{"code":"USDC"}]')).toThrow(/"issuer"/);
  });

  it('throws when an entry is not an object', () => {
    expect(() => parseAssetsJson('["USDC"]')).toThrow(/object/);
  });

  it('returns empty array for empty JSON array', () => {
    expect(parseAssetsJson('[]')).toEqual([]);
  });
});

describe('dedupeAssets', () => {
  it('removes duplicate code+issuer pairs', () => {
    const assets = [
      { assetCode: 'USDC', assetIssuer: 'GAAA' },
      { assetCode: 'USDC', assetIssuer: 'GAAA' },
      { assetCode: 'EURC', assetIssuer: 'GBBB' },
    ];
    expect(dedupeAssets(assets)).toEqual([
      { assetCode: 'USDC', assetIssuer: 'GAAA' },
      { assetCode: 'EURC', assetIssuer: 'GBBB' },
    ]);
  });

  it('keeps assets with same code but different issuers', () => {
    const assets = [
      { assetCode: 'USDC', assetIssuer: 'GAAA' },
      { assetCode: 'USDC', assetIssuer: 'GBBB' },
    ];
    expect(dedupeAssets(assets)).toHaveLength(2);
  });

  it('returns empty array unchanged', () => {
    expect(dedupeAssets([])).toEqual([]);
  });
});

describe('parseDecimalAmount / compareDecimalAmounts (7-decimal precision)', () => {
  const { parseDecimalAmount, compareDecimalAmounts, MAX_DECIMAL_PLACES } = jest.requireActual(
    '../src/assets',
  ) as typeof import('../src/assets');

  it('scales valid amounts to stroops', () => {
    const table: Array<[string, bigint]> = [
      ['0', 0n],
      ['1', 10_000_000n],
      ['007', 70_000_000n],
      ['0.1', 1_000_000n],
      ['1.5', 15_000_000n],
      ['-1.5', -15_000_000n],
      ['  2.0000001  ', 20_000_001n],
      ['0.0000001', 1n],
    ];
    for (const [input, expected] of table) {
      expect(parseDecimalAmount(input)).toBe(expected);
    }
  });

  it('accepts exactly MAX_DECIMAL_PLACES fractional digits', () => {
    expect(MAX_DECIMAL_PLACES).toBe(7);
    expect(parseDecimalAmount('1.' + '1'.repeat(MAX_DECIMAL_PLACES))).toBe(11_111_111n);
  });

  it('rejects one digit too many', () => {
    expect(() => parseDecimalAmount('1.' + '1'.repeat(MAX_DECIMAL_PLACES + 1))).toThrow(
      /8 fractional digits; Stellar assets support at most 7/,
    );
  });

  it.each(['', '   '])('rejects empty input %j', (input) => {
    expect(() => parseDecimalAmount(input)).toThrow('amount must be a non-empty decimal string.');
  });

  it.each(['1e5', '1E-7', 'abc', '1.', '.5', '--1', '+1', '1,5', '1 000'])(
    'rejects malformed or exponent input %j',
    (input) => {
      expect(() => parseDecimalAmount(input)).toThrow(/amount must be a decimal number/);
    },
  );

  it('compares exactly, including across leading zeros and negatives', () => {
    expect(compareDecimalAmounts('1', '1.0000000')).toBe(0);
    expect(compareDecimalAmounts('01.5', '1.4999999')).toBe(1);
    expect(compareDecimalAmounts('-1', '0')).toBe(-1);
    expect(compareDecimalAmounts('0.1', '0.1000001')).toBe(-1);
  });

  it('propagates parse errors from compareDecimalAmounts', () => {
    expect(() => compareDecimalAmounts('1', '1e3')).toThrow(/decimal number/);
  });
});

// ---------------------------------------------------------------------------
// Issue #689 — Multi-asset assets_json unauthorized and clawback policy parity
// ---------------------------------------------------------------------------

const PRIMARY_ISSUER = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
const EXTRA_ISSUER = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

/** Build a minimal HorizonAccount fixture with selected credit balances. */
function makeAccount(
  balances: Array<{ asset_code: string; asset_issuer: string; balance: string; is_clawback_enabled?: boolean; is_authorized?: boolean }>,
): HorizonAccount {
  return {
    id: 'account-1',
    account_id: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
    sequence: '1',
    subentry_count: 1,
    thresholds: { low_threshold: 0, med_threshold: 0, high_threshold: 0 },
    flags: { auth_required: false, auth_revocable: false, auth_immutable: false },
    balances: [
      { asset_type: 'native', balance: '10.0000000' } as any,
      ...balances.map((b) => ({
        asset_type: 'credit_alphanum4' as const,
        asset_code: b.asset_code,
        asset_issuer: b.asset_issuer,
        balance: b.balance,
        is_clawback_enabled: b.is_clawback_enabled ?? false,
        is_authorized: b.is_authorized ?? true,
        limit: '922337203685.4775807',
        buying_liabilities: '0.0000000',
        selling_liabilities: '0.0000000',
      })),
    ],
  } as HorizonAccount;
}

describe('deriveAssetReasonCode — per-asset reason code derivation', () => {
  it('returns SUCCESS when trustline exists and clawback is not enabled', () => {
    expect(deriveAssetReasonCode(true, false, false)).toBe('SUCCESS');
  });

  it('returns SUCCESS when trustline exists, clawback enabled, but strict mode off', () => {
    expect(deriveAssetReasonCode(true, true, false)).toBe('SUCCESS');
  });

  it('returns TRUSTLINE_MISSING when trustline does not exist (regardless of clawback or mode)', () => {
    expect(deriveAssetReasonCode(false, false, false)).toBe('TRUSTLINE_MISSING');
    expect(deriveAssetReasonCode(false, true, true)).toBe('TRUSTLINE_MISSING');
  });

  it('returns CLAWBACK_BLOCKED when trustline exists, clawback enabled, and strict mode on', () => {
    expect(deriveAssetReasonCode(true, true, true)).toBe('CLAWBACK_BLOCKED');
  });
});

describe('getAssetClawbackStatus', () => {
  it('returns clawbackEnabled: true when is_clawback_enabled is true', () => {
    const balance = {
      asset_type: 'credit_alphanum4' as const,
      asset_code: 'USDC',
      asset_issuer: PRIMARY_ISSUER,
      balance: '5.0000000',
      is_clawback_enabled: true,
      is_authorized: true,
      limit: '922337203685.4775807',
      buying_liabilities: '0.0000000',
      selling_liabilities: '0.0000000',
    };
    expect(getAssetClawbackStatus(balance).clawbackEnabled).toBe(true);
  });

  it('returns clawbackEnabled: false when is_clawback_enabled is false', () => {
    const balance = {
      asset_type: 'credit_alphanum4' as const,
      asset_code: 'USDC',
      asset_issuer: PRIMARY_ISSUER,
      balance: '5.0000000',
      is_clawback_enabled: false,
      is_authorized: true,
      limit: '922337203685.4775807',
      buying_liabilities: '0.0000000',
      selling_liabilities: '0.0000000',
    };
    expect(getAssetClawbackStatus(balance).clawbackEnabled).toBe(false);
  });

  it('returns clawbackEnabled: false when is_clawback_enabled is undefined', () => {
    const balance = {
      asset_type: 'credit_alphanum4' as const,
      asset_code: 'USDC',
      asset_issuer: PRIMARY_ISSUER,
      balance: '5.0000000',
      is_authorized: true,
      limit: '922337203685.4775807',
      buying_liabilities: '0.0000000',
      selling_liabilities: '0.0000000',
    } as any;
    expect(getAssetClawbackStatus(balance).clawbackEnabled).toBe(false);
  });

  it('returns clawbackEnabled: false for undefined balance (native asset path)', () => {
    expect(getAssetClawbackStatus(undefined).clawbackEnabled).toBe(false);
  });
});

describe('evaluateAssetReasonCodes — multi-asset policy parity (Issue #689)', () => {
  const primary = { assetCode: 'USDC', assetIssuer: PRIMARY_ISSUER };
  const extra = { assetCode: 'EURC', assetIssuer: EXTRA_ISSUER };

  it('reports SUCCESS for both primary and extra when both trustlines exist and pass', () => {
    const account = makeAccount([
      { asset_code: 'USDC', asset_issuer: PRIMARY_ISSUER, balance: '10.0000000' },
      { asset_code: 'EURC', asset_issuer: EXTRA_ISSUER, balance: '5.0000000' },
    ]);

    const results = evaluateAssetReasonCodes(account, primary, [extra], false);
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({ primary: true, reasonCode: 'SUCCESS', trustlineExists: true });
    expect(results[1]).toMatchObject({ primary: false, reasonCode: 'SUCCESS', trustlineExists: true });
  });

  it('reports TRUSTLINE_MISSING for extra asset when only primary trustline exists', () => {
    const account = makeAccount([
      { asset_code: 'USDC', asset_issuer: PRIMARY_ISSUER, balance: '10.0000000' },
    ]);

    const results = evaluateAssetReasonCodes(account, primary, [extra], false);
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({ primary: true, reasonCode: 'SUCCESS' });
    expect(results[1]).toMatchObject({ primary: false, reasonCode: 'TRUSTLINE_MISSING', trustlineExists: false });
  });

  it('reports TRUSTLINE_MISSING for primary when primary trustline is absent', () => {
    const account = makeAccount([
      { asset_code: 'EURC', asset_issuer: EXTRA_ISSUER, balance: '5.0000000' },
    ]);

    const results = evaluateAssetReasonCodes(account, primary, [extra], false);
    expect(results[0]).toMatchObject({ primary: true, reasonCode: 'TRUSTLINE_MISSING' });
    expect(results[1]).toMatchObject({ primary: false, reasonCode: 'SUCCESS' });
  });

  it('reports CLAWBACK_BLOCKED for extra asset in strict mode when extra has clawback enabled', () => {
    const account = makeAccount([
      { asset_code: 'USDC', asset_issuer: PRIMARY_ISSUER, balance: '10.0000000', is_clawback_enabled: false },
      { asset_code: 'EURC', asset_issuer: EXTRA_ISSUER, balance: '5.0000000', is_clawback_enabled: true },
    ]);

    const results = evaluateAssetReasonCodes(account, primary, [extra], true);
    expect(results[0]).toMatchObject({ primary: true, reasonCode: 'SUCCESS', clawbackEnabled: false });
    expect(results[1]).toMatchObject({ primary: false, reasonCode: 'CLAWBACK_BLOCKED', clawbackEnabled: true });
  });

  it('reports SUCCESS for extra asset in non-strict mode even when extra has clawback enabled', () => {
    const account = makeAccount([
      { asset_code: 'USDC', asset_issuer: PRIMARY_ISSUER, balance: '10.0000000' },
      { asset_code: 'EURC', asset_issuer: EXTRA_ISSUER, balance: '5.0000000', is_clawback_enabled: true },
    ]);

    const results = evaluateAssetReasonCodes(account, primary, [extra], false);
    expect(results[1]).toMatchObject({ primary: false, reasonCode: 'SUCCESS', clawbackEnabled: true });
  });

  it('reports CLAWBACK_BLOCKED for primary asset in strict mode when primary has clawback enabled', () => {
    const account = makeAccount([
      { asset_code: 'USDC', asset_issuer: PRIMARY_ISSUER, balance: '10.0000000', is_clawback_enabled: true },
      { asset_code: 'EURC', asset_issuer: EXTRA_ISSUER, balance: '5.0000000' },
    ]);

    const results = evaluateAssetReasonCodes(account, primary, [extra], true);
    expect(results[0]).toMatchObject({ primary: true, reasonCode: 'CLAWBACK_BLOCKED' });
    expect(results[1]).toMatchObject({ primary: false, reasonCode: 'SUCCESS' });
  });

  it('deduplicates the primary asset from the extra assets list', () => {
    // Extra list contains a duplicate of the primary — evaluateAssetReasonCodes must skip it.
    const account = makeAccount([
      { asset_code: 'USDC', asset_issuer: PRIMARY_ISSUER, balance: '10.0000000' },
    ]);

    const results = evaluateAssetReasonCodes(account, primary, [primary, extra], false);
    // primary + extra but not the duplicate of primary → 2 entries
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({ primary: true });
    expect(results[1]).toMatchObject({ primary: false, assetCode: 'EURC' });
  });

  it('returns only the primary when extra assets list is empty', () => {
    const account = makeAccount([
      { asset_code: 'USDC', asset_issuer: PRIMARY_ISSUER, balance: '10.0000000' },
    ]);

    const results = evaluateAssetReasonCodes(account, primary, [], false);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ primary: true, reasonCode: 'SUCCESS' });
  });

  it('mixed scenario: one pass, one missing, one clawback-blocked', () => {
    const thirdAsset = {
      assetCode: 'YUSDC',
      assetIssuer: 'GBBD47IF6LWK2P7MDEVSCWR7DPUWV3NY3DTQEVFL4TWVC5GIOTASHEX2',
    };
    const account = makeAccount([
      { asset_code: 'USDC', asset_issuer: PRIMARY_ISSUER, balance: '10.0000000' },
      // EURC missing (no trustline)
      {
        asset_code: 'YUSDC',
        asset_issuer: 'GBBD47IF6LWK2P7MDEVSCWR7DPUWV3NY3DTQEVFL4TWVC5GIOTASHEX2',
        balance: '1.0000000',
        is_clawback_enabled: true,
      },
    ]);

    const results = evaluateAssetReasonCodes(account, primary, [extra, thirdAsset], true);
    expect(results).toHaveLength(3);
    expect(results[0]).toMatchObject({ assetCode: 'USDC', reasonCode: 'SUCCESS' });
    expect(results[1]).toMatchObject({ assetCode: 'EURC', reasonCode: 'TRUSTLINE_MISSING' });
    expect(results[2]).toMatchObject({ assetCode: 'YUSDC', reasonCode: 'CLAWBACK_BLOCKED' });
  });
});

describe('resolveIssuerAuthFlagVerdict — unauthorized trustline policy parity (Issue #689)', () => {
  it('returns SUCCESS for a fully authorized trustline with no clawback', () => {
    const verdict = resolveIssuerAuthFlagVerdict({
      trustlineExists: true,
      trustlineAuthorized: true,
      clawbackEnabled: false,
      unauthorizedTrustlinePolicy: 'fail',
      clawbackStrictMode: false,
    });
    expect(verdict.reasonCode).toBe('SUCCESS');
    expect(verdict.authorizationBlocks).toBe(false);
    expect(verdict.clawbackBlocks).toBe(false);
    expect(verdict.notes).toHaveLength(0);
  });

  it('returns TRUSTLINE_MISSING when no trustline (policy: fail, strict: true)', () => {
    const verdict = resolveIssuerAuthFlagVerdict({
      trustlineExists: false,
      unauthorizedTrustlinePolicy: 'fail',
      clawbackStrictMode: true,
    });
    expect(verdict.reasonCode).toBe('TRUSTLINE_MISSING');
    expect(verdict.authorizationBlocks).toBe(false);
    expect(verdict.clawbackBlocks).toBe(false);
  });

  it('returns TRUSTLINE_UNAUTHORIZED for unauthorized trustline with policy: fail', () => {
    const verdict = resolveIssuerAuthFlagVerdict({
      trustlineExists: true,
      trustlineAuthorized: false,
      unauthorizedTrustlinePolicy: 'fail',
    });
    expect(verdict.reasonCode).toBe('TRUSTLINE_UNAUTHORIZED');
    expect(verdict.authorizationBlocks).toBe(true);
  });

  it('returns SUCCESS (with note) for unauthorized trustline with policy: warn', () => {
    const verdict = resolveIssuerAuthFlagVerdict({
      trustlineExists: true,
      trustlineAuthorized: false,
      unauthorizedTrustlinePolicy: 'warn',
    });
    expect(verdict.reasonCode).toBe('SUCCESS');
    expect(verdict.authorizationBlocks).toBe(false);
    expect(verdict.notes).toContain('unauthorized_warn');
  });

  it('returns SUCCESS (no note) for unauthorized trustline with policy: ignore', () => {
    const verdict = resolveIssuerAuthFlagVerdict({
      trustlineExists: true,
      trustlineAuthorized: false,
      unauthorizedTrustlinePolicy: 'ignore',
    });
    expect(verdict.reasonCode).toBe('SUCCESS');
    expect(verdict.notes).not.toContain('unauthorized_warn');
  });

  it('returns CLAWBACK_BLOCKED for clawback-enabled trustline in strict mode', () => {
    const verdict = resolveIssuerAuthFlagVerdict({
      trustlineExists: true,
      trustlineAuthorized: true,
      clawbackEnabled: true,
      clawbackStrictMode: true,
    });
    expect(verdict.reasonCode).toBe('CLAWBACK_BLOCKED');
    expect(verdict.clawbackBlocks).toBe(true);
  });

  it('TRUSTLINE_UNAUTHORIZED outranks CLAWBACK_BLOCKED (fail policy + strict mode)', () => {
    const verdict = resolveIssuerAuthFlagVerdict({
      trustlineExists: true,
      trustlineAuthorized: false,
      clawbackEnabled: true,
      unauthorizedTrustlinePolicy: 'fail',
      clawbackStrictMode: true,
    });
    // TRUSTLINE_UNAUTHORIZED takes precedence in the reason code even when
    // clawback is also enabled under strict mode (see decision table row
    // 'unauthorized-fail-clawback-strict'). Both block flags are true.
    expect(verdict.reasonCode).toBe('TRUSTLINE_UNAUTHORIZED');
    expect(verdict.authorizationBlocks).toBe(true);
    expect(verdict.clawbackBlocks).toBe(true); // both computed, but unauthorized outranks in reasonCode
  });

  it('reports all issuer flag notes when flags are set', () => {
    const verdict = resolveIssuerAuthFlagVerdict({
      trustlineExists: true,
      trustlineAuthorized: true,
      authRequired: true,
      authRevocable: true,
      authImmutable: true,
    });
    expect(verdict.notes).toContain('auth_required');
    expect(verdict.notes).toContain('auth_revocable');
    expect(verdict.notes).toContain('auth_immutable');
  });

  it('applies the full published decision table without divergence', () => {
    for (const row of ISSUER_AUTH_FLAG_DECISION_TABLE) {
      const verdict = resolveIssuerAuthFlagVerdict(row.state);
      expect(verdict.reasonCode).toBe(row.reasonCode);
    }
  });
});
