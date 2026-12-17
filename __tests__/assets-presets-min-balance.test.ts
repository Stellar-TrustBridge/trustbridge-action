/**
 * Issues #1024 and #1025 — meetsMinimumBalance boundaries and CAMPAIGN_PRESETS.
 */
import {
  CAMPAIGN_PRESETS,
  MAX_DECIMAL_PLACES,
  assertValidAssetCode,
  assertValidAssetIssuer,
  getCampaignPreset,
  meetsMinimumBalance,
} from '../src/assets';

describe('meetsMinimumBalance boundaries (7-decimal precision)', () => {
  it('passes when the balance equals the minimum', () => {
    expect(meetsMinimumBalance('100', '100.0000000')).toBe(true);
  });

  it('fails one stroop below the minimum and passes one stroop above', () => {
    expect(meetsMinimumBalance('99.9999999', '100')).toBe(false);
    expect(meetsMinimumBalance('100.0000001', '100')).toBe(true);
  });

  it('handles values past the float-safe range exactly', () => {
    expect(meetsMinimumBalance('922337203685.4775807', '922337203685.4775807')).toBe(true);
    expect(meetsMinimumBalance('922337203685.4775806', '922337203685.4775807')).toBe(false);
  });

  it('treats a zero minimum as always met for non-negative balances', () => {
    expect(meetsMinimumBalance('0', '0')).toBe(true);
    expect(meetsMinimumBalance('-0.0000001', '0')).toBe(false);
  });

  it('throws on more than MAX_DECIMAL_PLACES digits instead of rounding', () => {
    expect(MAX_DECIMAL_PLACES).toBe(7);
    expect(() => meetsMinimumBalance('1', '1.00000001')).toThrow(/fractional digits/);
  });

  it('throws on malformed input', () => {
    expect(() => meetsMinimumBalance('', '1')).toThrow(/non-empty/);
    expect(() => meetsMinimumBalance('1', 'abc')).toThrow(/decimal number/);
  });
});

describe('CAMPAIGN_PRESETS', () => {
  it.each(Object.entries(CAMPAIGN_PRESETS))('preset "%s" is internally consistent', (key, preset) => {
    expect(preset.id).toBe(key);
    expect(['public', 'testnet']).toContain(preset.network);
    expect(preset.horizonUrl).toMatch(/^https:\/\//);
    expect(preset.horizonUrl.includes('testnet')).toBe(preset.network === 'testnet');
    expect(() => assertValidAssetCode(preset.assetCode)).not.toThrow();
    expect(() => assertValidAssetIssuer(preset.assetIssuer)).not.toThrow();
    expect(Number(preset.minXlmReserve)).toBeGreaterThan(0);
  });

  it('uses different USDC issuers for testnet and public presets', () => {
    expect(CAMPAIGN_PRESETS.testnet.assetIssuer).toBe(CAMPAIGN_PRESETS['testnet-usdc'].assetIssuer);
    expect(CAMPAIGN_PRESETS.public.assetIssuer).toBe(CAMPAIGN_PRESETS.mainnet.assetIssuer);
    expect(CAMPAIGN_PRESETS.testnet.assetIssuer).not.toBe(CAMPAIGN_PRESETS.public.assetIssuer);
  });

  it('looks presets up case-insensitively and ignores surrounding whitespace', () => {
    expect(getCampaignPreset('  TestNet ')).toBe(CAMPAIGN_PRESETS.testnet);
    expect(getCampaignPreset('Mainnet')).toBe(CAMPAIGN_PRESETS.mainnet);
  });

  it('returns undefined for unknown, empty or missing names', () => {
    expect(getCampaignPreset('futurenet')).toBeUndefined();
    expect(getCampaignPreset('')).toBeUndefined();
    expect(getCampaignPreset(undefined)).toBeUndefined();
  });
});
