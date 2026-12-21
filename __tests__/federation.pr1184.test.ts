import {
  isFederationAddress,
  parseFederationAddress,
  validateFederationUsername,
  validateFederationDomain,
  resolveFederationAddress,
  validateMemo,
  MEMO_TEXT_MAX_BYTES,
  FederationResolution,
} from '../src/federation';

// Mock the SSRF-safe fetch layer so no test in this file can reach the real
// network or perform DNS lookups. The jest network guard (see
// jest.setup.network-guard.js) fails any test that attempts an un-mocked
// fetch/http(s).request/dns.lookup, so every resolution path must be stubbed.
const mockFetchSSRFSafe = jest.fn();
jest.mock('../src/ssrf', () => ({
  fetchSSRFSafe: (...args: unknown[]) => mockFetchSSRFSafe(...args),
}));

beforeEach(() => {
  mockFetchSSRFSafe.mockReset();
});

describe('isFederationAddress', () => {
  it('accepts valid federation address format', () => {
    expect(isFederationAddress('user*domain.com')).toBe(true);
    expect(isFederationAddress('alice*stellar.org')).toBe(true);
    expect(isFederationAddress('bob123*example.io')).toBe(true);
  });

  it('rejects addresses without *', () => {
    expect(isFederationAddress('userdomain.com')).toBe(false);
    expect(isFederationAddress('user@domain.com')).toBe(false);
  });

  it('rejects addresses with * at the start', () => {
    expect(isFederationAddress('*domain.com')).toBe(false);
  });

  it('rejects addresses with * at the end', () => {
    expect(isFederationAddress('user*')).toBe(false);
  });

  it('rejects addresses with multiple *', () => {
    expect(isFederationAddress('user*domain*com')).toBe(false);
  });

  it('rejects empty or null input', () => {
    expect(isFederationAddress('')).toBe(false);
    expect(isFederationAddress(null as unknown as string)).toBe(false);
    expect(isFederationAddress(undefined as unknown as string)).toBe(false);
  });
});

describe('parseFederationAddress', () => {
  it('parses valid federation address', () => {
    const result = parseFederationAddress('user*domain.com');
    expect(result).toEqual({ username: 'user', domain: 'domain.com' });
  });

  it('parses federation address with whitespace', () => {
    const result = parseFederationAddress('  user  *  domain.com  ');
    expect(result).toEqual({ username: 'user', domain: 'domain.com' });
  });

  it('returns null for invalid format', () => {
    expect(parseFederationAddress('')).toBeNull();
    expect(parseFederationAddress('userdomain.com')).toBeNull();
    expect(parseFederationAddress('*domain.com')).toBeNull();
    expect(parseFederationAddress('user*')).toBeNull();
  });

  it('returns null for null/undefined input', () => {
    expect(parseFederationAddress(null as unknown as string)).toBeNull();
    expect(parseFederationAddress(undefined as unknown as string)).toBeNull();
  });
});

describe('validateFederationUsername', () => {
  it('accepts valid usernames', () => {
    expect(validateFederationUsername('alice')).toEqual({ valid: true, errors: [] });
    expect(validateFederationUsername('bob123')).toEqual({ valid: true, errors: [] });
    expect(validateFederationUsername('user-name')).toEqual({ valid: true, errors: [] });
    expect(validateFederationUsername('user_name')).toEqual({ valid: true, errors: [] });
    expect(validateFederationUsername('user.name')).toEqual({ valid: true, errors: [] });
  });

  it('rejects empty username', () => {
    const result = validateFederationUsername('');
    expect(result.valid).toBe(false);
    expect(result.errors[0]).toMatch(/empty/i);
  });

  it('rejects usernames that are too long', () => {
    const longUsername = 'a'.repeat(33);
    const result = validateFederationUsername(longUsername);
    expect(result.valid).toBe(false);
    expect(result.errors[0]).toMatch(/32 characters/i);
  });

  it('rejects usernames with invalid characters', () => {
    const result = validateFederationUsername('user name');
    expect(result.valid).toBe(false);
    expect(result.errors[0]).toMatch(/alphanumeric/i);
  });

  it('rejects usernames with shell metacharacters', () => {
    const result = validateFederationUsername('user;rm -rf /');
    expect(result.valid).toBe(false);
  });
});

describe('validateFederationDomain', () => {
  it('accepts valid domains', () => {
    expect(validateFederationDomain('domain.com')).toEqual({ valid: true, errors: [] });
    expect(validateFederationDomain('stellar.org')).toEqual({ valid: true, errors: [] });
    expect(validateFederationDomain('example.io')).toEqual({ valid: true, errors: [] });
  });

  it('rejects empty domain', () => {
    const result = validateFederationDomain('');
    expect(result.valid).toBe(false);
    expect(result.errors[0]).toMatch(/empty/i);
  });

  it('rejects localhost', () => {
    const result = validateFederationDomain('localhost');
    expect(result.valid).toBe(false);
    expect(result.errors[0]).toMatch(/blocked address/i);
  });

  it('rejects private IP domains', () => {
    expect(validateFederationDomain('127.0.0.1').valid).toBe(false);
    expect(validateFederationDomain('10.0.0.1').valid).toBe(false);
    expect(validateFederationDomain('192.168.1.1').valid).toBe(false);
    expect(validateFederationDomain('169.254.169.254').valid).toBe(false);
  });

  it('rejects metadata endpoints', () => {
    const result = validateFederationDomain('metadata.google.internal');
    expect(result.valid).toBe(false);
    expect(result.errors[0]).toMatch(/blocked address/i);
  });
});

describe('resolveFederationAddress', () => {
  it('returns null for invalid federation address format', async () => {
    const result = await resolveFederationAddress('not-a-federation');
    expect(result).toBeNull();
    expect(mockFetchSSRFSafe).not.toHaveBeenCalled();
  });

  it('returns null for invalid username', async () => {
    const result = await resolveFederationAddress('user name*domain.com');
    expect(result).toBeNull();
    expect(mockFetchSSRFSafe).not.toHaveBeenCalled();
  });

  it('returns null for invalid domain', async () => {
    const result = await resolveFederationAddress('user*localhost');
    expect(result).toBeNull();
    expect(mockFetchSSRFSafe).not.toHaveBeenCalled();
  });

  it('returns null when stellar.toml fetch fails', async () => {
    mockFetchSSRFSafe.mockResolvedValue({
      ok: false,
      error: 'Connection refused',
    });

    const result = await resolveFederationAddress('user*nonexistent.domain');
    expect(result).toBeNull();
    expect(mockFetchSSRFSafe).toHaveBeenCalledTimes(1);
  });

  it('returns null when TOML has no federation server', async () => {
    const mockToml = `
# No federation server here
[FEDERATION_SERVER]
forward_url = ""
`;
    mockFetchSSRFSafe.mockResolvedValue({
      ok: true,
      text: jest.fn().mockResolvedValue(mockToml),
    });

    const result = await resolveFederationAddress('user*domain.com');
    expect(result).toBeNull();
    expect(mockFetchSSRFSafe).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// Memo validation — validateMemo()
// ---------------------------------------------------------------------------

describe('validateMemo', () => {
  // -------------------------------------------------------------------------
  // Happy path: no memo
  // -------------------------------------------------------------------------
  it('returns valid when memo_type and memo are both absent', () => {
    const result = validateMemo(undefined, undefined);
    expect(result.valid).toBe(true);
  });

  it('ignores a memo value when memo_type is absent (non-standard server)', () => {
    // Some servers return memo without memo_type; we don't reject this.
    const result = validateMemo(undefined, 'some-value');
    expect(result.valid).toBe(true);
  });

  // -------------------------------------------------------------------------
  // Happy path: text memo
  // -------------------------------------------------------------------------
  it('accepts a valid text memo', () => {
    const result = validateMemo('text', 'payment-ref-42');
    expect(result).toMatchObject({ valid: true, memoType: 'text', memo: 'payment-ref-42' });
  });

  it('accepts a text memo at exactly 28 bytes', () => {
    const exactly28 = 'a'.repeat(MEMO_TEXT_MAX_BYTES);
    const result = validateMemo('text', exactly28);
    expect(result.valid).toBe(true);
  });

  // -------------------------------------------------------------------------
  // Happy path: id memo
  // -------------------------------------------------------------------------
  it('accepts a valid id memo (zero)', () => {
    const result = validateMemo('id', '0');
    expect(result).toMatchObject({ valid: true, memoType: 'id', memo: '0' });
  });

  it('accepts a valid id memo (max uint64)', () => {
    const result = validateMemo('id', '18446744073709551615');
    expect(result.valid).toBe(true);
  });

  // -------------------------------------------------------------------------
  // Happy path: hash memo
  // -------------------------------------------------------------------------
  it('accepts a valid hash memo (64 hex chars)', () => {
    const hash = 'a'.repeat(64);
    const result = validateMemo('hash', hash);
    expect(result).toMatchObject({ valid: true, memoType: 'hash', memo: hash });
  });

  // -------------------------------------------------------------------------
  // Failure paths
  // -------------------------------------------------------------------------
  it('rejects an unknown memo_type', () => {
    const result = validateMemo('bogus', 'value');
    expect(result.valid).toBe(false);
  });

  it('rejects a text memo longer than 28 bytes', () => {
    const tooLong = 'a'.repeat(MEMO_TEXT_MAX_BYTES + 1);
    const result = validateMemo('text', tooLong);
    expect(result.valid).toBe(false);
  });

  it('rejects a text memo with multi-byte characters exceeding 28 bytes', () => {
    // Each emoji is 4 bytes in UTF-8; 8 emojis = 32 bytes > 28.
    const result = validateMemo('text', '😀'.repeat(8));
    expect(result.valid).toBe(false);
  });

  it('rejects a non-numeric id memo', () => {
    const result = validateMemo('id', 'not-a-number');
    expect(result.valid).toBe(false);
  });

  it('rejects an id memo exceeding uint64 max', () => {
    const result = validateMemo('id', '18446744073709551616');
    expect(result.valid).toBe(false);
  });

  it('rejects a hash memo that is not 64 hex chars', () => {
    expect(validateMemo('hash', 'abc').valid).toBe(false);
    expect(validateMemo('hash', 'z'.repeat(64)).valid).toBe(false);
  });

  it('rejects a memo_type provided without a memo value', () => {
    const result = validateMemo('text', undefined);
    expect(result.valid).toBe(false);
  });
});

// Keep the imported type referenced so lint/typecheck stay happy.
const _typeCheck: FederationResolution | null = null;
void _typeCheck;
