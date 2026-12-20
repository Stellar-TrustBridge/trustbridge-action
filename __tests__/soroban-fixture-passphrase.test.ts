/**
 * Targeted tests for Issue #1099 — `getSorobanContractFixture` and
 * `fetchSorobanNetworkPassphrase` in `src/soroban.ts`.
 *
 * Covers:
 *   - Happy paths: every canonical fixture key in `SOROBAN_CONTRACT_FIXTURES`,
 *     valid JSON-RPC `getNetwork` request shape & passphrase extraction.
 *   - Failure paths: unknown/prototype fixture keys, retryable HTTP statuses
 *     (429, 502, 503, 504), non-retryable HTTP statuses (400, 401, 404, 500),
 *     network failures vs abort/timeout failures, invalid JSON bodies, and
 *     missing/blank/non-string `result.passphrase` values.
 */

import fetch from 'node-fetch';
import {
  ContractLookupError,
  SOROBAN_CONTRACT_FIXTURES,
  fetchSorobanNetworkPassphrase,
  getSorobanContractFixture,
  type SorobanContractFixture,
} from '../src/soroban';

jest.mock('node-fetch');
const mockFetch = fetch as jest.MockedFunction<typeof fetch>;

const RPC_URL = 'https://soroban-testnet.stellar.org';
const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';

function mockJsonResponse(body: unknown, status = 200): void {
  mockFetch.mockResolvedValueOnce({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as never);
}

describe('getSorobanContractFixture and fetchSorobanNetworkPassphrase (Issue #1099)', () => {
  beforeEach(() => {
    mockFetch.mockReset();
  });

  describe('getSorobanContractFixture', () => {
    it('returns the exact canonical fixture string for every documented fixture key', () => {
      const keys = Object.keys(SOROBAN_CONTRACT_FIXTURES) as SorobanContractFixture[];
      expect(keys.length).toBeGreaterThanOrEqual(7);
      for (const key of keys) {
        expect(getSorobanContractFixture(key)).toBe(SOROBAN_CONTRACT_FIXTURES[key]);
      }
    });

    it('throws a non-retryable ContractLookupError for unknown or prototype fixture keys', () => {
      for (const unknownKey of ['unknownFixture', '', 'toString', 'constructor']) {
        let caught: unknown;
        try {
          getSorobanContractFixture(unknownKey as SorobanContractFixture);
        } catch (err) {
          caught = err;
        }
        expect(caught).toBeInstanceOf(ContractLookupError);
        const lookupErr = caught as ContractLookupError;
        expect(lookupErr.retryable).toBe(false);
        expect(lookupErr.message).toContain(`Unknown Soroban contract fixture: "${unknownKey}"`);
      }
    });
  });

  describe('fetchSorobanNetworkPassphrase', () => {
    it('sends JSON-RPC getNetwork POST and returns the network passphrase on 200', async () => {
      mockJsonResponse({ jsonrpc: '2.0', id: 1, result: { passphrase: TESTNET_PASSPHRASE } });

      const passphrase = await fetchSorobanNetworkPassphrase(RPC_URL, 5000);

      expect(passphrase).toBe(TESTNET_PASSPHRASE);
      expect(mockFetch).toHaveBeenCalledTimes(1);
      const [url, init] = mockFetch.mock.calls[0];
      expect(url).toBe(RPC_URL);
      expect(init?.method).toBe('POST');
      expect(init?.headers).toEqual({ 'Content-Type': 'application/json' });
      expect(JSON.parse(String(init?.body))).toEqual({
        jsonrpc: '2.0',
        id: 1,
        method: 'getNetwork',
      });
    });

    it.each([429, 502, 503, 504])(
      'throws a retryable ContractLookupError on HTTP %i',
      async (status) => {
        mockJsonResponse({}, status);

        const err = await fetchSorobanNetworkPassphrase(RPC_URL).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(ContractLookupError);
        expect((err as ContractLookupError).retryable).toBe(true);
        expect((err as ContractLookupError).message).toContain(`retryable status ${status}`);
      },
    );

    it.each([400, 401, 403, 404, 500])(
      'throws a non-retryable ContractLookupError on HTTP %i',
      async (status) => {
        mockJsonResponse({}, status);

        const err = await fetchSorobanNetworkPassphrase(RPC_URL).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(ContractLookupError);
        expect((err as ContractLookupError).retryable).toBe(false);
        expect((err as ContractLookupError).message).toContain(`non-retryable status ${status}`);
      },
    );

    it('marks abort/timeout fetch rejections as retryable and other network errors as non-retryable', async () => {
      mockFetch.mockRejectedValueOnce(new Error('The operation was aborted due to timeout'));
      const timeoutErr = await fetchSorobanNetworkPassphrase(RPC_URL).catch((e: unknown) => e);
      expect(timeoutErr).toBeInstanceOf(ContractLookupError);
      expect((timeoutErr as ContractLookupError).retryable).toBe(true);

      mockFetch.mockRejectedValueOnce(new Error('ENOTFOUND soroban-testnet.stellar.org'));
      const dnsErr = await fetchSorobanNetworkPassphrase(RPC_URL).catch((e: unknown) => e);
      expect(dnsErr).toBeInstanceOf(ContractLookupError);
      expect((dnsErr as ContractLookupError).retryable).toBe(false);
      expect((dnsErr as ContractLookupError).message).toContain('ENOTFOUND');
    });

    it('throws a non-retryable ContractLookupError when response body is invalid JSON', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => {
          throw new SyntaxError('Unexpected token < in JSON');
        },
      } as never);

      const err = await fetchSorobanNetworkPassphrase(RPC_URL).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ContractLookupError);
      expect((err as ContractLookupError).retryable).toBe(false);
      expect((err as ContractLookupError).message).toContain('invalid JSON');
    });

    it.each([
      ['null body', null],
      ['missing result', {}],
      ['missing passphrase', { result: {} }],
      ['empty passphrase', { result: { passphrase: '' } }],
      ['whitespace passphrase', { result: { passphrase: '   \t  ' } }],
      ['non-string passphrase', { result: { passphrase: 12345 } }],
    ])(
      'throws a non-retryable ContractLookupError when getNetwork returns %s',
      async (_label, payload) => {
        mockJsonResponse(payload);

        const err = await fetchSorobanNetworkPassphrase(RPC_URL).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(ContractLookupError);
        expect((err as ContractLookupError).retryable).toBe(false);
        expect((err as ContractLookupError).message).toContain(
          'did not include a network passphrase',
        );
      },
    );
  });
});
