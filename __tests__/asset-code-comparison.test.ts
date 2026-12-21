/**
 * Issue #1095 — `normalizeAssetCodeForComparison` with mixed-case custom
 * codes, and the trustline lookups that depend on it.
 */
import {
  findTrustlineBalance,
  hasTrustline,
  normalizeAssetCodeForComparison,
  type HorizonAccount,
  type HorizonBalance,
} from '../src/horizon';
import { assetCodesEqual, normalizeAssetCode } from '../src/assets';

const ISSUER = `GB${'C'.repeat(50)}WXYZ`;
const OTHER_ISSUER = `GD${'E'.repeat(50)}WXYZ`;

function credit(code: string, issuer: string = ISSUER): HorizonBalance {
  return {
    balance: '10.0000000',
    asset_type: code.trim().length > 4 ? 'credit_alphanum12' : 'credit_alphanum4',
    asset_code: code,
    asset_issuer: issuer,
    buying_liabilities: '0.0000000',
    selling_liabilities: '0.0000000',
  };
}

function account(balances: HorizonBalance[]): HorizonAccount {
  return {
    id: 'acct',
    account_id: 'acct',
    sequence: '1',
    subentry_count: balances.length,
    balances: [
      { balance: '100.0000000', asset_type: 'native', buying_liabilities: '0', selling_liabilities: '0' },
      ...balances,
    ],
  } as HorizonAccount;
}

describe('normalizeAssetCodeForComparison (Issue #1095)', () => {
  it.each([
    ['yXLM', 'YXLM'],
    ['usd1', 'USD1'],
    ['UsDc', 'USDC'],
    ['  usdc  ', 'USDC'],
    ['\tlongcode12\n', 'LONGCODE12'],
    ['USDC', 'USDC'],
  ])('normalizes %j to %j', (input, expected) => {
    expect(normalizeAssetCodeForComparison(input)).toBe(expected);
  });

  it('is idempotent', () => {
    const once = normalizeAssetCodeForComparison(' yXlm ');
    expect(normalizeAssetCodeForComparison(once)).toBe(once);
  });

  it('returns an empty string for empty, null or undefined input', () => {
    expect(normalizeAssetCodeForComparison('')).toBe('');
    expect(normalizeAssetCodeForComparison(null as unknown as string)).toBe('');
    expect(normalizeAssetCodeForComparison(undefined as unknown as string)).toBe('');
  });

  it('does not strip internal characters, so distinct codes stay distinct', () => {
    expect(normalizeAssetCodeForComparison('US DC')).not.toBe(normalizeAssetCodeForComparison('USDC'));
    expect(normalizeAssetCodeForComparison('USD1')).not.toBe(normalizeAssetCodeForComparison('USDI'));
  });

  it('is what src/assets.ts re-exports as normalizeAssetCode', () => {
    expect(normalizeAssetCode('yXLM')).toBe(normalizeAssetCodeForComparison('yXLM'));
    expect(assetCodesEqual('yXLM', ' YXLM ')).toBe(true);
    expect(assetCodesEqual('yXLM', 'XLM')).toBe(false);
  });
});

describe('trustline matching with mixed-case codes (Issue #1095)', () => {
  it('matches a configured mixed-case code against Horizon’s canonical code', () => {
    const acct = account([credit('YXLM')]);
    expect(hasTrustline(acct, 'yXLM', ISSUER)).toBe(true);
    expect(findTrustlineBalance(acct, ' yxlm ', ISSUER)?.asset_code).toBe('YXLM');
  });

  it('matches when Horizon reports the custom code in mixed case', () => {
    const acct = account([credit('usd1')]);
    expect(hasTrustline(acct, 'USD1', ISSUER)).toBe(true);
  });

  it('does not match a different code', () => {
    const acct = account([credit('USDC')]);
    expect(hasTrustline(acct, 'usd1', ISSUER)).toBe(false);
    expect(findTrustlineBalance(acct, 'usd1', ISSUER)).toBeUndefined();
  });

  it('does not match the right code from a different issuer', () => {
    const acct = account([credit('YXLM', OTHER_ISSUER)]);
    expect(hasTrustline(acct, 'yXLM', ISSUER)).toBe(false);
  });

  it('never matches an empty configured code against the native balance', () => {
    const acct = account([]);
    expect(hasTrustline(acct, '', ISSUER)).toBe(false);
  });
});
