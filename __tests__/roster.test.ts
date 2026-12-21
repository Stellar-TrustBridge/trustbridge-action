import { fetchDashboardRoster, parseRosterCsv } from '../src/roster';

// Mock validateSsrfSafeUrl so we don't need real network
jest.mock('../src/validation', () => {
  const original = jest.requireActual('../src/validation');
  return {
    ...original,
    validateSsrfSafeUrl: jest.fn((url: string, fieldName: string, opts: any = {}) => {
      if (url.includes('ssrf-invalid')) {
        return { valid: false, errors: ['disallowed IP'] };
      }
      if (url.startsWith('http://') && !opts.allowHttp) {
        return { valid: false, errors: ['must use https'] };
      }
      return { valid: true, errors: [] };
    }),
  };
});

describe('fetchDashboardRoster', () => {
  const mockFetch = jest.fn();

  beforeEach(() => {
    mockFetch.mockReset();
  });

  it('rejects an empty URL', async () => {
    await expect(fetchDashboardRoster('', 'secret', 1000, true, mockFetch as any)).rejects.toThrow('empty');
  });

  it('rejects an SSRF-invalid URL even if HTTP is allowed', async () => {
    await expect(fetchDashboardRoster('http://ssrf-invalid.local', 'secret', 1000, true, mockFetch as any)).rejects.toThrow('security validation');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('rejects an HTTP URL if allowHttp is false', async () => {
    await expect(fetchDashboardRoster('http://valid.com', 'secret', 1000, false, mockFetch as any)).rejects.toThrow('security validation');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('rejects a redirect leading to SSRF-invalid destination', async () => {
    mockFetch.mockResolvedValueOnce({
      status: 302,
      headers: {
        get: (name: string) => name === 'location' ? 'http://ssrf-invalid.local' : null
      }
    });
    await expect(fetchDashboardRoster('https://valid.com', 'secret', 1000, true, mockFetch as any)).rejects.toThrow('redirect failed security validation');
  });

  it('handles an HTTP error', async () => {
    mockFetch.mockResolvedValueOnce({ status: 500, ok: false });
    await expect(fetchDashboardRoster('https://valid.com', 'secret', 1000, true, mockFetch as any)).rejects.toThrow('HTTP 500');
  });

  it('rejects an oversize body', async () => {
    const reader = {
      read: jest.fn()
        .mockResolvedValueOnce({ done: false, value: new Uint8Array(1024 * 1024 + 1) })
        .mockResolvedValueOnce({ done: true }),
      releaseLock: jest.fn(),
    };
    mockFetch.mockResolvedValueOnce({
      status: 200,
      ok: true,
      body: { getReader: () => reader }
    });
    await expect(fetchDashboardRoster('https://valid.com', 'secret', 1000, true, mockFetch as any)).rejects.toThrow('size limit');
  });

  it('handles invalid JSON', async () => {
    const reader = {
      read: jest.fn()
        .mockResolvedValueOnce({ done: false, value: Buffer.from('not json') })
        .mockResolvedValueOnce({ done: true }),
      releaseLock: jest.fn(),
    };
    mockFetch.mockResolvedValueOnce({
      status: 200,
      ok: true,
      body: { getReader: () => reader }
    });
    await expect(fetchDashboardRoster('https://valid.com', 'secret', 1000, true, mockFetch as any)).rejects.toThrow('invalid JSON');
  });

  it('parses a valid map (unsigned request)', async () => {
    const jsonStr = JSON.stringify({ "GABC": "G123", "  gdef  ": "  g456  " });
    const reader = {
      read: jest.fn()
        .mockResolvedValueOnce({ done: false, value: Buffer.from(jsonStr) })
        .mockResolvedValueOnce({ done: true }),
      releaseLock: jest.fn(),
    };
    mockFetch.mockResolvedValueOnce({
      status: 200,
      ok: true,
      body: { getReader: () => reader }
    });
    const result = await fetchDashboardRoster('https://valid.com', '', 1000, true, mockFetch as any);
    expect(result).toEqual({ gabc: 'G123', gdef: 'g456' });
    
    // Check that HMAC headers were NOT sent
    const callArgs = mockFetch.mock.calls[0][1];
    expect(callArgs.headers['X-TrustBridge-Signature']).toBeUndefined();
  });

  it('parses a valid map (signed request)', async () => {
    const jsonStr = JSON.stringify({ "GABC": "G123" });
    const reader = {
      read: jest.fn()
        .mockResolvedValueOnce({ done: false, value: Buffer.from(jsonStr) })
        .mockResolvedValueOnce({ done: true }),
      releaseLock: jest.fn(),
    };
    mockFetch.mockResolvedValueOnce({
      status: 200,
      ok: true,
      body: { getReader: () => reader }
    });
    const result = await fetchDashboardRoster('https://valid.com', 'my-secret', 1000, true, mockFetch as any);
    expect(result).toEqual({ gabc: 'G123' });
    
    // Check that HMAC headers WERE sent
    const callArgs = mockFetch.mock.calls[0][1];
    expect(callArgs.headers['X-TrustBridge-Signature']).toMatch(/^sha256=[0-9a-f]+$/);
    expect(callArgs.headers['X-TrustBridge-Timestamp']).toBeDefined();
  });

  it('handles an async iterable body (Node stream)', async () => {
    const jsonStr = JSON.stringify({ "GABC": "G123" });
    const asyncIterable = {
      async *[Symbol.asyncIterator]() {
        yield Buffer.from(jsonStr.slice(0, 5));
        yield Buffer.from(jsonStr.slice(5));
      }
    };
    mockFetch.mockResolvedValueOnce({
      status: 200,
      ok: true,
      body: asyncIterable
    });
    const result = await fetchDashboardRoster('https://valid.com', '', 1000, true, mockFetch as any);
    expect(result).toEqual({ gabc: 'G123' });
  });

  it('handles a fallback arrayBuffer body (No stream)', async () => {
    const jsonStr = JSON.stringify({ "GABC": "G123" });
    const buffer = Buffer.from(jsonStr);
    mockFetch.mockResolvedValueOnce({
      status: 200,
      ok: true,
      body: {}, // No getReader or Symbol.asyncIterator
      arrayBuffer: async () => buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength)
    });
    const result = await fetchDashboardRoster('https://valid.com', '', 1000, true, mockFetch as any);
    expect(result).toEqual({ gabc: 'G123' });
  });

  it('enforces timeout on fetch requests', async () => {
    // Test that AbortSignal timeout is passed to fetch
    const mockFetchWithTimeout = jest.fn().mockImplementationOnce(() => {
      throw new Error('AbortError: The operation was aborted.');
    });
    await expect(fetchDashboardRoster('https://valid.com', '', 500, true, mockFetchWithTimeout as any)).rejects.toThrow('Failed to fetch dashboard roster');

    // Verify fetch was called with the correct signal
    expect(mockFetchWithTimeout).toHaveBeenCalledWith(
      'https://valid.com',
      expect.objectContaining({
        method: 'GET',
        signal: expect.any(AbortSignal)
      })
    );
  });

  // -------------------------------------------------------------------------
  // Additional branch coverage (Issue #1138)
  // -------------------------------------------------------------------------

  it('rejects a response whose HMAC signature does not match the secret', async () => {
    const jsonStr = JSON.stringify({ "GABC": "G123" });
    const reader = {
      read: jest.fn()
        .mockResolvedValueOnce({ done: false, value: Buffer.from(jsonStr) })
        .mockResolvedValueOnce({ done: true }),
      releaseLock: jest.fn(),
    };
    mockFetch.mockResolvedValueOnce({
      status: 200,
      ok: true,
      headers: {
        get: (name: string) => {
          if (name.toLowerCase() === 'x-trustbridge-signature') return 'sha256=deadbeef';
          if (name.toLowerCase() === 'x-trustbridge-timestamp') return String(Date.now());
          return null;
        }
      },
      body: { getReader: () => reader }
    });
    await expect(
      fetchDashboardRoster('https://valid.com', 'my-secret', 1000, true, mockFetch as any)
    ).rejects.toThrow(/signature|hmac|mismatch/i);
  });

  it('rejects an oversize body delivered via async iterable', async () => {
    const chunk = new Uint8Array(1024 * 1024);
    const asyncIterable = {
      async *[Symbol.asyncIterator]() {
        yield chunk;
        yield chunk;
      }
    };
    mockFetch.mockResolvedValueOnce({
      status: 200,
      ok: true,
      body: asyncIterable
    });
    await expect(
      fetchDashboardRoster('https://valid.com', '', 1000, true, mockFetch as any)
    ).rejects.toThrow('size limit');
  });

  it('rejects an oversize body delivered via arrayBuffer fallback', async () => {
    const big = new Uint8Array(1024 * 1024 + 1);
    mockFetch.mockResolvedValueOnce({
      status: 200,
      ok: true,
      body: {},
      arrayBuffer: async () => big.buffer
    });
    await expect(
      fetchDashboardRoster('https://valid.com', '', 1000, true, mockFetch as any)
    ).rejects.toThrow('size limit');
  });

  it('allows an HTTP URL when allowHttp is true', async () => {
    const jsonStr = JSON.stringify({ "GABC": "G123" });
    const reader = {
      read: jest.fn()
        .mockResolvedValueOnce({ done: false, value: Buffer.from(jsonStr) })
        .mockResolvedValueOnce({ done: true }),
      releaseLock: jest.fn(),
    };
    mockFetch.mockResolvedValueOnce({
      status: 200,
      ok: true,
      body: { getReader: () => reader }
    });
    const result = await fetchDashboardRoster('http://valid.com', '', 1000, true, mockFetch as any);
    expect(result).toEqual({ gabc: 'G123' });
  });

  it('rejects a redirect with no Location header', async () => {
    mockFetch.mockResolvedValueOnce({
      status: 302,
      headers: { get: () => null }
    });
    await expect(
      fetchDashboardRoster('https://valid.com', '', 1000, true, mockFetch as any)
    ).rejects.toThrow(/redirect/i);
  });

  it('rejects a redirect to an HTTP URL when allowHttp is false', async () => {
    mockFetch.mockResolvedValueOnce({
      status: 302,
      headers: {
        get: (name: string) => name === 'location' ? 'http://valid.com' : null
      }
    });
    await expect(
      fetchDashboardRoster('https://valid.com', '', 1000, false, mockFetch as any)
    ).rejects.toThrow('redirect failed security validation');
  });

  it('rejects a non-object JSON payload', async () => {
    const jsonStr = JSON.stringify(['not', 'a', 'map']);
    const reader = {
      read: jest.fn()
        .mockResolvedValueOnce({ done: false, value: Buffer.from(jsonStr) })
        .mockResolvedValueOnce({ done: true }),
      releaseLock: jest.fn(),
    };
    mockFetch.mockResolvedValueOnce({
      status: 200,
      ok: true,
      body: { getReader: () => reader }
    });
    await expect(
      fetchDashboardRoster('https://valid.com', '', 1000, true, mockFetch as any)
    ).rejects.toThrow();
  });

  it('rejects a response with a missing body', async () => {
    mockFetch.mockResolvedValueOnce({
      status: 200,
      ok: true,
      body: null
    });
    await expect(
      fetchDashboardRoster('https://valid.com', '', 1000, true, mockFetch as any)
    ).rejects.toThrow();
  });
});

// ---------------------------------------------------------------------------
// parseRosterCsv (Issue #798)
// ---------------------------------------------------------------------------

describe('parseRosterCsv', () => {
  // Real, checksum-valid G-addresses (StrKey) — isValidStellarAddress performs
  // full CRC16/XMODEM validation, so arbitrary strings will not pass.
  const ADDR_1 = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
  const ADDR_2 = 'GBHWA4MCSOSLLRWX5D4QUGZMHVHF64EBSKR3JROW474ASGRLHRGV4VA6';
  const ADDR_3 = 'GBNGW7ENT2X4BUPC6MCBKJRXJBMWU64MTWXL7UHB6IBRIJJWI5MGS27V';
  // A structurally-valid Soroban contract ("C...") address — contract
  // addresses are validated structurally (StrKey shape), not by checksum.
  const C_ADDR = 'C' + 'A'.repeat(55);

  describe('happy path', () => {
    it('parses a single-column CSV of addresses (no header)', () => {
      const csv = `${ADDR_1}\n${ADDR_2}\n${ADDR_3}`;
      const result = parseRosterCsv(csv);

      expect(result.addresses).toEqual([ADDR_1, ADDR_2, ADDR_3]);
      expect(result.addressMap).toEqual({});
      expect(result.duplicates).toEqual([]);
      expect(result.invalid).toEqual([]);
      expect(result.summary).toEqual({
        totalDataRows: 3,
        validCount: 3,
        duplicateCount: 0,
        invalidCount: 0,
      });
    });

    it('parses a login,address CSV with header', () => {
      const csv = `login,address\nalice,${ADDR_1}\nbob,${ADDR_2}`;
      const result = parseRosterCsv(csv);

      expect(result.addresses).toEqual([ADDR_1, ADDR_2]);
      expect(result.addressMap).toEqual({ alice: ADDR_1, bob: ADDR_2 });
      expect(result.invalid).toEqual([]);
      expect(result.summary.validCount).toBe(2);
    });

    it('accepts a Soroban contract address', () => {
      const csv = `${C_ADDR}`;
      const result = parseRosterCsv(csv);

      expect(result.addresses).toEqual([C_ADDR]);
      expect(result.invalid).toEqual([]);
    });
  });

  describe('malformed rows and edge cases', () => {
    it('reports invalid addresses with row numbers', () => {
      const csv = `${ADDR_1}\nnot-an-address\n${ADDR_2}`;
      const result = parseRosterCsv(csv);

      expect(result.addresses).toEqual([ADDR_1, ADDR_2]);
      expect(result.invalid).toHaveLength(1);
      expect(result.invalid[0].row).toBe(2);
      expect(result.invalid[0].value).toBe('not-an-address');
      expect(result.summary.invalidCount).toBe(1);
    });

    it('deduplicates repeated addresses', () => {
      const csv = `${ADDR_1}\n${ADDR_1}\n${ADDR_2}`;
      const result = parseRosterCsv(csv);

      expect(result.addresses).toEqual([ADDR_1, ADDR_2]);
      expect(result.duplicates).toHaveLength(1);
      expect(result.summary.duplicateCount).toBe(1);
    });

    it('handles an empty CSV', () => {
      const result = parseRosterCsv('');

      expect(result.addresses).toEqual([]);
      expect(result.invalid).toEqual([]);
      expect(result.summary.totalDataRows).toBe(0);
    });

    it('handles blank lines and surrounding whitespace', () => {
      const csv = `  ${ADDR_1}  \n\n   \n${ADDR_2}`;
      const result = parseRosterCsv(csv);

      expect(result.addresses).toEqual([ADDR_1, ADDR_2]);
      expect(result.invalid).toEqual([]);
    });

    it('reports a row with too many columns as invalid', () => {
      const csv = `login,address\nalice,${ADDR_1},extra`;
      const result = parseRosterCsv(csv);

      expect(result.invalid).toHaveLength(1);
      expect(result.invalid[0].row).toBe(2);
    });

    it('reports a row with a missing address column as invalid', () => {
      const csv = `login,address\nalice`;
      const result = parseRosterCsv(csv);

      expect(result.invalid).toHaveLength(1);
      expect(result.invalid[0].row).toBe(2);
    });

    it('handles quoted fields containing commas', () => {
      const csv = `login,address\n"alice,smith",${ADDR_1}`;
      const result = parseRosterCsv(csv);

      expect(result.addresses).toEqual([ADDR_1]);
      expect(result.addressMap).toEqual({ 'alice,smith': ADDR_1 });
    });

    it('handles CRLF line endings', () => {
      const csv = `${ADDR_1}\r\n${ADDR_2}\r\n`;
      const result = parseRosterCsv(csv);

      expect(result.addresses).toEqual([ADDR_1, ADDR_2]);
      expect(result.invalid).toEqual([]);
    });
  });
});
