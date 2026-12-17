/**
 * Issue #1026 — direct unit tests for getAssetClawbackStatus.
 */
import { getAssetClawbackStatus } from '../src/assets';
import type { HorizonBalanceCredit } from '../src/horizon';

const ISSUER = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';

function credit(overrides: Partial<HorizonBalanceCredit> = {}): HorizonBalanceCredit {
  return {
    balance: '10.0000000',
    asset_type: 'credit_alphanum4',
    asset_code: 'USDC',
    asset_issuer: ISSUER,
    buying_liabilities: '0',
    selling_liabilities: '0',
    ...overrides,
  };
}

describe('getAssetClawbackStatus', () => {
  it('reports clawback enabled when the trustline flag is true', () => {
    expect(getAssetClawbackStatus(credit({ is_clawback_enabled: true }))).toEqual({
      clawbackEnabled: true,
    });
  });

  it('reports clawback disabled when the flag is false or absent', () => {
    expect(getAssetClawbackStatus(credit({ is_clawback_enabled: false }))).toEqual({
      clawbackEnabled: false,
    });
    expect(getAssetClawbackStatus(credit())).toEqual({ clawbackEnabled: false });
  });

  it('treats a missing trustline (undefined balance) as clawback disabled', () => {
    expect(getAssetClawbackStatus(undefined)).toEqual({ clawbackEnabled: false });
  });

  it('treats native XLM, which has no clawback flag, as disabled', () => {
    const native = {
      balance: '10.0000000',
      asset_type: 'native',
      buying_liabilities: '0',
      selling_liabilities: '0',
    } as unknown as HorizonBalanceCredit;
    expect(getAssetClawbackStatus(native)).toEqual({ clawbackEnabled: false });
  });

  it.each(['true', 'yes', 1, null, {}])(
    'only trusts a boolean true; malformed flag %j is disabled',
    (flag) => {
      const balance = credit({ is_clawback_enabled: flag as unknown as boolean });
      expect(getAssetClawbackStatus(balance)).toEqual({ clawbackEnabled: false });
    },
  );
});
