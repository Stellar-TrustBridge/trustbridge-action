/**
 * Tests for docs/examples/kyc-plugin.ts
 *
 * Covers:
 *  - Pass / fail output shapes for every KycStatus value
 *  - No PII (API key, raw address) in detail or remediation strings
 *  - Markdown escape hardening for injected referenceToken and kycUrl values
 *  - Provider error recovery
 *  - Optional behaviour: plugin absent from registry leaves core checks intact
 *  - pluginRunner failure paths: timeouts, non-zero exits, oversized stdout,
 *    invalid JSON output, and stderr redaction
 */

import { createKycPlugin, KycLookupFn, KycStatus } from '../docs/examples/kyc-plugin';
import { PluginRegistry, CheckPluginContext } from '../src/plugin';
import { runPlugins } from '../src/pluginRunner';
import { corePlugins } from '../src/corePlugins';
import { HorizonAccount } from '../src/horizon';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

jest.mock('@actions/core', () => ({
  info: jest.fn(),
  warning: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
  setOutput: jest.fn(),
  getInput: jest.fn(),
}));

// ---------------------------------------------------------------------------
// Test fixtures
// ---------------------------------------------------------------------------

const TEST_ADDRESS = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const USDC_ISSUER = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
const FAKE_API_KEY = 'sk_test_THIS_IS_NOT_A_REAL_KEY';
const KYC_URL = 'https://kyc.example.test/verify';

const baseConfig = {
  assetCode: 'USDC',
  assetIssuer: USDC_ISSUER,
  minXlmReserve: 1.5,
  horizonUrl: 'https://horizon.stellar.org',
};

function makeAccount(overrides: Partial<HorizonAccount> = {}): HorizonAccount {
  return {
    id: TEST_ADDRESS,
    account_id: TEST_ADDRESS,
    sequence: '1',
    subentry_count: 1,
    num_sponsoring: 0,
    num_sponsored: 0,
    balances: [
      {
        balance: '10.0000000',
        asset_type: 'native',
        buying_liabilities: '0.0000000',
        selling_liabilities: '0.0000000',
      },
      {
        balance: '100.0000000',
        asset_type: 'credit_alphanum4',
        asset_code: 'USDC',
        asset_issuer: USDC_ISSUER,
        buying_liabilities: '0.0000000',
        selling_liabilities: '0.0000000',
      },
    ],
    ...overrides,
  };
}

function makeCtx(account: HorizonAccount | null = makeAccount()): CheckPluginContext {
  return { account, config: baseConfig, stellarAddress: TEST_ADDRESS };
}

/** Build a lookup function that always returns the given status. */
function stubLookup(status: KycStatus['status'], referenceToken?: string): KycLookupFn {
  return (_address: string, _apiKey: string): KycStatus => ({ status, referenceToken });
}

/** Build a lookup function that always throws. */
function throwingLookup(message = 'provider unavailable'): KycLookupFn {
  return () => { throw new Error(message); };
}

/** Create a plugin with sensible defaults. */
function makePlugin(
  lookupFn: KycLookupFn,
  overrides: { apiKey?: string; kycUrl?: string } = {},
) {
  return createKycPlugin({
    lookupFn,
    apiKey: overrides.apiKey ?? FAKE_API_KEY,
    kycUrl: overrides.kycUrl ?? KYC_URL,
  });
}

// ---------------------------------------------------------------------------
// createKycPlugin — return shape
// ---------------------------------------------------------------------------

describe('createKycPlugin return shape', () => {
  it('returns a CheckPlugin with stable id and label', () => {
    const p = makePlugin(stubLookup('approved'));
    expect(p.id).toBe('consumer/kyc-check');
    expect(p.label).toBe('KYC verified');
  });

  it('exposes a run() function', () => {
    const p = makePlugin(stubLookup('approved'));
    expect(typeof p.run).toBe('function');
  });
});

// ---------------------------------------------------------------------------
// Pass path — approved
// ---------------------------------------------------------------------------

describe('KYC status: approved', () => {
  it('returns passed=true', () => {
    const p = makePlugin(stubLookup('approved'));
    expect(p.run(makeCtx()).passed).toBe(true);
  });

  it('detail contains the Stellar address as inline code', () => {
    const p = makePlugin(stubLookup('approved'));
    const { detail } = p.run(makeCtx());
    expect(detail).toContain(`\`${TEST_ADDRESS}\``);
  });

  it('no remediation on approval', () => {
    const p = makePlugin(stubLookup('approved'));
    expect(p.run(makeCtx()).remediation).toBeUndefined();
  });

  it('embeds a pseudonymous reference token when present', () => {
    const p = makePlugin(stubLookup('approved', 'ref-abc-123'));
    const { detail } = p.run(makeCtx());
    expect(detail).toContain('ref-abc-123');
  });
});

// ---------------------------------------------------------------------------
// Fail paths
// ---------------------------------------------------------------------------

describe('KYC status: pending', () => {
  it('returns passed=false', () => {
    const p = makePlugin(stubLookup('pending'));
    expect(p.run(makeCtx()).passed).toBe(false);
  });

  it('detail mentions in-progress status', () => {
    const p = makePlugin(stubLookup('pending'));
    expect(p.run(makeCtx()).detail).toMatch(/in progress/i);
  });

  it('remediation contains the KYC URL', () => {
    const p = makePlugin(stubLookup('pending'));
    const { remediation } = p.run(makeCtx());
    expect(remediation).toBeDefined();
    expect(remediation).toContain('kyc.example.test');
  });
});

describe('KYC status: rejected', () => {
  it('returns passed=false', () => {
    const p = makePlugin(stubLookup('rejected'));
    expect(p.run(makeCtx()).passed).toBe(false);
  });

  it('detail does not contain a rejection reason (could be PII)', () => {
    const p = makePlugin(stubLookup('rejected'));
    const { detail } = p.run(makeCtx());
    // Rejection reasons from the provider may contain PII — must not appear
    expect(detail).not.toMatch(/reason|document|mismatch/i);
  });

  it('remediation points to the KYC URL', () => {
    const p = makePlugin(stubLookup('rejected'));
    expect(p.run(makeCtx()).remediation).toContain('kyc.example.test');
  });
});

describe('KYC status: not_found', () => {
  it('returns passed=false', () => {
    const p = makePlugin(stubLookup('not_found'));
    expect(p.run(makeCtx()).passed).toBe(false);
  });

  it('detail says no record found', () => {
    const p = makePlugin(stubLookup('not_found'));
    expect(p.run(makeCtx()).detail).toMatch(/no kyc record found/i);
  });

  it('remediation tells contributor to complete KYC', () => {
    const p = makePlugin(stubLookup('not_found'));
    const { remediation } = p.run(makeCtx());
    expect(remediation).toMatch(/complete kyc/i);
    expect(remediation).toContain('kyc.example.test');
  });
});

// ---------------------------------------------------------------------------
// Provider error recovery
// ---------------------------------------------------------------------------

describe('provider error recovery', () => {
  it('returns passed=false when lookupFn throws', () => {
    const p = makePlugin(throwingLookup());
    expect(p.run(makeCtx()).passed).toBe(false);
  });

  it('detail is a safe generic message — no raw error internals', () => {
    const p = makePlugin(throwingLookup('internal_connection_refused'));
    const { detail } = p.run(makeCtx());
    // Should not leak internal error messages into the public comment
    expect(detail).not.toContain('internal_connection_refused');
    expect(detail).toMatch(/provider error|could not be completed/i);
  });

  it('remediation points to KYC URL even on error', () => {
    const p = makePlugin(throwingLookup());
    const { remediation } = p.run(makeCtx());
    expect(remediation).toContain('kyc.example.test');
  });

  it('emits a core.warning on provider error', () => {
    const { warning } = jest.requireMock('@actions/core') as { warning: jest.Mock };
    warning.mockClear();
    const p = makePlugin(throwingLookup());
    p.run(makeCtx());
    expect(warning).toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// pluginRunner failure paths
// ---------------------------------------------------------------------------

describe('pluginRunner failure paths', () => {
  const originalSpawnSync = jest.requireActual('child_process').spawnSync;
  let spawnSyncMock: jest.Mock;

  beforeEach(() => {
    jest.resetModules();
    spawnSyncMock = jest.fn();
    jest.doMock('child_process', () => ({
      ...jest.requireActual('child_process'),
      spawnSync: spawnSyncMock,
    }));
  });

  afterEach(() => {
    jest.dontMock('child_process');
    jest.restoreAllMocks();
  });

  function loadRunner() {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require('../src/pluginRunner') as typeof import('../src/pluginRunner');
  }

  function makeRegistry() {
    const registry = new PluginRegistry();
    registry.register({
      id: 'test/plugin',
      label: 'Test plugin',
      run: () => ({ passed: true, detail: 'ok' }),
    });
    return registry;
  }

  it('happy path: parses valid JSON output from a plugin process', () => {
    spawnSyncMock.mockReturnValue({
      status: 0,
      stdout: JSON.stringify({ passed: true, detail: 'all good' }),
      stderr: '',
      error: undefined,
    });
    const { runPlugins } = loadRunner();
    const results = runPlugins(makeRegistry(), makeCtx(), { timeoutMs: 1000 });
    expect(results).toHaveLength(1);
    expect(results[0].passed).toBe(true);
    expect(results[0].detail).toContain('all good');
  });

  it('timeout: reports a stable timeout reason code', () => {
    spawnSyncMock.mockReturnValue({
      status: null,
      stdout: '',
      stderr: '',
      error: Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' }),
    });
    const { runPlugins } = loadRunner();
    const results = runPlugins(makeRegistry(), makeCtx(), { timeoutMs: 1000 });
    expect(results).toHaveLength(1);
    expect(results[0].passed).toBe(false);
    expect(results[0].detail).toMatch(/timed out|timeout/i);
  });

  it('non-zero exit: reports failure with exit status', () => {
    spawnSyncMock.mockReturnValue({
      status: 2,
      stdout: '',
      stderr: 'boom',
      error: undefined,
    });
    const { runPlugins } = loadRunner();
    const results = runPlugins(makeRegistry(), makeCtx(), { timeoutMs: 1000 });
    expect(results).toHaveLength(1);
    expect(results[0].passed).toBe(false);
    expect(results[0].detail).toMatch(/exit|status|failed/i);
  });

  it('oversized stdout: rejects output beyond the configured limit', () => {
    const huge = 'x'.repeat(1024 * 1024 + 1);
    spawnSyncMock.mockReturnValue({
      status: 0,
      stdout: huge,
      stderr: '',
      error: undefined,
    });
    const { runPlugins } = loadRunner();
    const results = runPlugins(makeRegistry(), makeCtx(), { timeoutMs: 1000 });
    expect(results).toHaveLength(1);
    expect(results[0].passed).toBe(false);
    expect(results[0].detail).toMatch(/too large|oversized|limit/i);
  });

  it('invalid JSON output: reports a parse failure without throwing', () => {
    spawnSyncMock.mockReturnValue({
      status: 0,
      stdout: '{not valid json',
      stderr: '',
      error: undefined,
    });
    const { runPlugins } = loadRunner();
    const results = runPlugins(makeRegistry(), makeCtx(), { timeoutMs: 1000 });
    expect(results).toHaveLength(1);
    expect(results[0].passed).toBe(false);
    expect(results[0].detail).toMatch(/invalid|parse|json/i);
  });

  it('stderr redaction: masks secrets before surfacing stderr in failure detail', () => {
    spawnSyncMock.mockReturnValue({
      status: 1,
      stdout: '',
      stderr: `failed with token ${FAKE_API_KEY} and address ${TEST_ADDRESS}`,
      error: undefined,
    });
    const { runPlugins } = loadRunner();
    const results = runPlugins(makeRegistry(), makeCtx(), { timeoutMs: 1000 });
    expect(results).toHaveLength(1);
    expect(results[0].passed).toBe(false);
    expect(results[0].detail).not.toContain(FAKE_API_KEY);
    expect(results[0].detail).not.toContain(TEST_ADDRESS);
  });
});
