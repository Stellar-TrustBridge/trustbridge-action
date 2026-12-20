/**
 * @file horizon-dispatcher.test.ts
 *
 * Tests for the HTTP fetch stack used by TrustBridge Horizon requests.
 *
 * Node 20 ships with a built-in `fetch` backed by `undici`. TrustBridge
 * injects a `fetchFn` option so tests can provide deterministic mock
 * implementations without touching real sockets. These tests verify:
 *
 * 1. Timeout (AbortController) fires for hung sockets and produces a
 *    retryable HorizonError with status 408.
 * 2. A slow-responding mock (delayed > timeoutMs) triggers the same path.
 * 3. Repeated timeouts exhaust the retry budget and surface the error.
 * 4. A parent AbortSignal (job cancellation) aborts immediately, non-retryably.
 * 5. HTTP/2-style ECONNRESET is treated as a retryable transport error.
 * 6. 404 account-not-found is non-retryable and surfaces a stable reason code.
 * 7. 5xx responses are retried and exhaust the retry budget.
 * 8. Rate-limit headers (429 + Retry-After) are honoured and surfaced.
 */

import { fetchAccount, HorizonError, FetchLike } from '../src/horizon';
import type { Response } from 'node-fetch';

// ---------------------------------------------------------------------------
// Test fixtures
// ---------------------------------------------------------------------------

const PRIMARY_HORIZON = 'https://horizon.stellar.org';
/** Valid 56-character G-address */
const TEST_ADDRESS = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

/**
 * Build a minimal options object shared across all dispatcher tests.
 * maxRetries is left to each test to override where relevant.
 */
const baseOptions = {
  cacheTtlMs: 0,           // disable in-memory cache so every call hits the mock
  retryBaseDelayMs: 0,     // no backoff delays in unit tests
  retryMaxDelayMs: 0,
  retryMaxTotalWaitMs: 1_000_000, // generous total cap so backoff maths don't interfere
};

// ---------------------------------------------------------------------------
// Helper — make a minimal successful Horizon account response body
// ---------------------------------------------------------------------------

function makeAccountBody(address: string = TEST_ADDRESS) {
  return {
    id: address,
    account_id: address,
    sequence: '1',
    subentry_count: 0,
    num_sponsoring: 0,
    num_sponsored: 0,
    balances: [
      { balance: '10.0000000', asset_type: 'native', buying_liabilities: '0', selling_liabilities: '0' },
    ],
  };
}

// ---------------------------------------------------------------------------
// Helper — build a mock fetch that returns a JSON response immediately
// ---------------------------------------------------------------------------

function makeJsonResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  const lower = Object.fromEntries(
    Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]),
  );
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    headers: { get: (name: string) => lower[name.toLowerCase()] ?? null },
    json: async () => body,
  } as unknown as Response;
}

// ---------------------------------------------------------------------------
// Suite 1: Timeout — hung socket (never resolves)
// ---------------------------------------------------------------------------

describe('Horizon dispatcher: timeout — hung socket', () => {
  it('throws a retryable HorizonError (status 408) when fetch never resolves', async () => {
    /**
     * Mock a fetch that never settles — simulates a hung TCP connection.
     * The per-request AbortController inside fetchAccountOnce should fire
     * after `timeoutMs` and abort the in-flight request.
     */
    const hungFetch: FetchLike = jest.fn((_url, init) => {
      return new Promise<Response>((_resolve, reject) => {
        // When the AbortController fires, forward it as an AbortError.
        const signal = (init as RequestInit | undefined)?.signal as AbortSignal | undefined;
        if (signal) {
          signal.addEventListener('abort', () => {
            const err = Object.assign(new Error('The operation was aborted'), {
              name: 'AbortError',
            });
            reject(err);
          });
        }
        // Otherwise this promise never settles — intentionally.
      });
    });

    await expect(
      fetchAccount(PRIMARY_HORIZON, TEST_ADDRESS, {
        ...baseOptions,
        maxRetries: 0,
        timeoutMs: 50,   // very short timeout
        fetchFn: hungFetch,
      }),
    ).rejects.toMatchObject({
      statusCode: 408,
      retryable: true,
    } satisfies Partial<HorizonError>);

    expect(hungFetch).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// Suite 2: Timeout — delayed response that exceeds timeoutMs
// ---------------------------------------------------------------------------

describe('Horizon dispatcher: timeout — delayed response', () => {
  it('rejects with a "timed out" HorizonError when response arrives after timeoutMs', async () => {
    /**
     * Mock a fetch that resolves after 2× the configured timeoutMs.
     * In practice the AbortController fires first and the delayed resolve
     * is irrelevant — the error path is exercised regardless.
     */
    const timeoutMs = 50;

    const delayedFetch: FetchLike = jest.fn((_url, init) => {
      return new Promise<Response>((resolve, reject) => {
        const signal = (init as RequestInit | undefined)?.signal as AbortSignal | undefined;
        if (signal) {
          signal.addEventListener('abort', () => {
            const err = Object.assign(new Error('The operation was aborted'), {
              name: 'AbortError',
            });
            reject(err);
          });
        }
        // Resolve after 2× the timeout — the abort will fire first.
        setTimeout(() => resolve(makeJsonResponse(200, makeAccountBody())), timeoutMs * 2);
      });
    });

    const error = await fetchAccount(PRIMARY_HORIZON, TEST_ADDRESS, {
      ...baseOptions,
      maxRetries: 0,
      timeoutMs,
      fetchFn: delayedFetch,
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(HorizonError);
    const horizonError = error as HorizonError;
    expect(horizonError.message).toMatch(/timed out/i);
    expect(horizonError.statusCode).toBe(408);
    expect(horizonError.retryable).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Suite 3: Timeout retried and ultimately fails
// ---------------------------------------------------------------------------

describe('Horizon dispatcher: timeout retried and exhausted', () => {
  it('retries on each timeout and throws after maxRetries are exhausted', async () => {
    /**
     * Mock fetch that always times out. With maxRetries: 2 the action
     * should make 3 attempts total (1 initial + 2 retries) and then throw.
     */
    let callCount = 0;

    const alwaysTimeoutFetch: FetchLike = jest.fn((_url, init) => {
      callCount += 1;
      return new Promise<Response>((_resolve, reject) => {
        const signal = (init as RequestInit | undefined)?.signal as AbortSignal | undefined;
        if (signal) {
          signal.addEventListener('abort', () => {
            const err = Object.assign(new Error('The operation was aborted'), {
              name: 'AbortError',
            });
            reject(err);
          });
        }
      });
    });

    await expect(
      fetchAccount(PRIMARY_HORIZON, TEST_ADDRESS, {
        ...baseOptions,
        maxRetries: 2,
        timeoutMs: 30,
        fetchFn: alwaysTimeoutFetch,
      }),
    ).rejects.toMatchObject({
      statusCode: 408,
      retryable: true,
    } satisfies Partial<HorizonError>);

    // 1 initial attempt + 2 retries = 3 total calls
    expect(callCount).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// Suite 4: Parent AbortSignal — job cancellation
// ---------------------------------------------------------------------------

describe('Horizon dispatcher: parent AbortSignal (job cancellation)', () => {
  it('throws a non-retryable HorizonError with "job cancelled" when parent signal is already aborted', async () => {
    /**
     * Abort the parent controller *before* calling fetchAccount so the
     * pre-flight check fires immediately without touching the network.
     */
    const controller = new AbortController();
    controller.abort();

    const neverCalledFetch: FetchLike = jest.fn(() => {
      throw new Error('fetch should not be called when parent signal is aborted');
    });

    const error = await fetchAccount(PRIMARY_HORIZON, TEST_ADDRESS, {
      ...baseOptions,
      maxRetries: 2,
      timeoutMs: 1_000,
      signal: controller.signal,
      fetchFn: neverCalledFetch,
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(HorizonError);
    const horizonError = error as HorizonError;
    expect(horizonError.message).toMatch(/job cancelled/i);
    expect(horizonError.retryable).toBe(false);
    expect(neverCalledFetch).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Suite 5: Transport error — ECONNRESET is retryable
// ---------------------------------------------------------------------------

describe('Horizon dispatcher: transport error — ECONNRESET', () => {
  it('treats ECONNRESET as a retryable transport error and retries', async () => {
    let callCount = 0;

    const resetFetch: FetchLike = jest.fn(() => {
      callCount += 1;
      if (callCount === 1) {
        const err = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
        return Promise.reject(err);
      }
      return Promise.resolve(makeJsonResponse(200, makeAccountBody()));
    });

    const account = await fetchAccount(PRIMARY_HORIZON, TEST_ADDRESS, {
      ...baseOptions,
      maxRetries: 2,
      timeoutMs: 1_000,
      fetchFn: resetFetch,
    });

    expect(account.account_id).toBe(TEST_ADDRESS);
    expect(callCount).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Suite 6: 404 account-not-found — non-retryable
// ---------------------------------------------------------------------------

describe('Horizon dispatcher: 404 account not found', () => {
  it('does not retry a 404 and surfaces a non-retryable HorizonError', async () => {
    const notFoundFetch: FetchLike = jest.fn(() =>
      Promise.resolve(
        makeJsonResponse(404, {
          status: 404,
          title: 'Resource Missing',
          detail: 'The resource at the url requested was not found.',
        }),
      ),
    );

    const error = await fetchAccount(PRIMARY_HORIZON, TEST_ADDRESS, {
      ...baseOptions,
      maxRetries: 3,
      timeoutMs: 1_000,
      fetchFn: notFoundFetch,
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(HorizonError);
    const horizonError = error as HorizonError;
    expect(horizonError.statusCode).toBe(404);
    expect(horizonError.retryable).toBe(false);
    // 404 must not be retried — exactly one attempt.
    expect(notFoundFetch).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// Suite 7: 5xx — retried and exhausted
// ---------------------------------------------------------------------------

describe('Horizon dispatcher: 5xx server errors', () => {
  it('retries 5xx responses and throws after the retry budget is exhausted', async () => {
    let callCount = 0;

    const serverErrorFetch: FetchLike = jest.fn(() => {
      callCount += 1;
      return Promise.resolve(
        makeJsonResponse(503, { status: 503, title: 'Service Unavailable' }),
      );
    });

    const error = await fetchAccount(PRIMARY_HORIZON, TEST_ADDRESS, {
      ...baseOptions,
      maxRetries: 2,
      timeoutMs: 1_000,
      fetchFn: serverErrorFetch,
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(HorizonError);
    const horizonError = error as HorizonError;
    expect(horizonError.statusCode).toBe(503);
    expect(horizonError.retryable).toBe(true);
    // 1 initial attempt + 2 retries = 3 total calls.
    expect(callCount).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// Suite 8: Rate-limit headers — 429 with Retry-After
// ---------------------------------------------------------------------------

describe('Horizon dispatcher: rate-limit headers', () => {
  it('honours Retry-After on a 429 and succeeds once the limit clears', async () => {
    let callCount = 0;

    const rateLimitedFetch: FetchLike = jest.fn(() => {
      callCount += 1;
      if (callCount === 1) {
        return Promise.resolve(
          makeJsonResponse(
            429,
            { status: 429, title: 'Too Many Requests' },
            { 'Retry-After': '0', 'X-RateLimit-Remaining': '0' },
          ),
        );
      }
      return Promise.resolve(makeJsonResponse(200, makeAccountBody()));
    });

    const account = await fetchAccount(PRIMARY_HORIZON, TEST_ADDRESS, {
      ...baseOptions,
      maxRetries: 2,
      timeoutMs: 1_000,
      fetchFn: rateLimitedFetch,
    });

    expect(account.account_id).toBe(TEST_ADDRESS);
    expect(callCount).toBe(2);
  });

  it('surfaces a retryable HorizonError when 429 persists past the retry budget', async () => {
    const alwaysRateLimitedFetch: FetchLike = jest.fn(() =>
      Promise.resolve(
        makeJsonResponse(
          429,
          { status: 429, title: 'Too Many Requests' },
          { 'Retry-After': '0' },
        ),
      ),
    );

    const error = await fetchAccount(PRIMARY_HORIZON, TEST_ADDRESS, {
      ...baseOptions,
      maxRetries: 1,
      timeoutMs: 1_000,
      fetchFn: alwaysRateLimitedFetch,
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(HorizonError);
    const horizonError = error as HorizonError;
    expect(horizonError.statusCode).toBe(429);
    expect(horizonError.retryable).toBe(true);
    expect(alwaysRateLimitedFetch).toHaveBeenCalledTimes(2);
  });
});
