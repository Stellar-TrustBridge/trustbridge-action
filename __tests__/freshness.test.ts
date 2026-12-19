import {
  isFresh,
  freshnessRemainingMs,
  type FreshnessStamp,
} from '../src/freshness';
import { makeHorizonAccount } from './helpers/horizon-account';

const TTL_MS = 30_000;
const BASE_NOW = 1_700_000_000_000;

function stampAt(cachedAt: number): FreshnessStamp {
  return { cachedAt, ttlMs: TTL_MS };
}

describe('freshness TTL for cached Horizon account payloads', () => {
  it('treats a payload cached within the TTL as fresh (happy path)', () => {
    const account = makeHorizonAccount({ nativeBalance: '42.0000000' });
    const stamp = stampAt(BASE_NOW);

    expect(isFresh(stamp, BASE_NOW)).toBe(true);
    expect(isFresh(stamp, BASE_NOW + TTL_MS - 1)).toBe(true);
    expect(freshnessRemainingMs(stamp, BASE_NOW + 1_000)).toBe(TTL_MS - 1_000);
    expect(account.balances[0].balance).toBe('42.0000000');
  });

  it('treats a payload cached exactly at the TTL boundary as stale (failure path)', () => {
    const stamp = stampAt(BASE_NOW);

    expect(isFresh(stamp, BASE_NOW + TTL_MS)).toBe(false);
    expect(freshnessRemainingMs(stamp, BASE_NOW + TTL_MS)).toBe(0);
  });

  it('treats an expired payload as stale so Wave rechecks refetch', () => {
    const stamp = stampAt(BASE_NOW);

    expect(isFresh(stamp, BASE_NOW + TTL_MS + 1)).toBe(false);
    expect(freshnessRemainingMs(stamp, BASE_NOW + TTL_MS + 5_000)).toBe(0);
  });

  it('handles clock skew when the clock moves backward', () => {
    const stamp = stampAt(BASE_NOW);

    // Clock jumped back before the cache write: must not be treated as fresh forever.
    expect(isFresh(stamp, BASE_NOW - 60_000)).toBe(false);
    expect(freshnessRemainingMs(stamp, BASE_NOW - 60_000)).toBe(0);
  });

  it('handles clock skew when the clock moves forward past the TTL', () => {
    const stamp = stampAt(BASE_NOW);

    expect(isFresh(stamp, BASE_NOW + TTL_MS * 10)).toBe(false);
  });

  it('rejects malformed stamps with a stable result', () => {
    expect(isFresh({ cachedAt: Number.NaN, ttlMs: TTL_MS }, BASE_NOW)).toBe(false);
    expect(isFresh({ cachedAt: BASE_NOW, ttlMs: -1 }, BASE_NOW)).toBe(false);
    expect(freshnessRemainingMs({ cachedAt: Number.NaN, ttlMs: TTL_MS }, BASE_NOW)).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Issue #1045 — fetchHorizonRoot / checkLedgerFreshness error handling
// ---------------------------------------------------------------------------
import { fetchHorizonRoot, checkLedgerFreshness, FRESHNESS_REASONS } from '../src/freshness';

describe('fetchHorizonRoot (Issue #1045)', () => {
  const okResponse = (body: unknown): Response =>
    ({ ok: true, status: 200, json: async () => body }) as unknown as Response;

  it('happy path: returns the parsed root and requests `<url>/` with Accept: application/json', async () => {
    const root = { history_latest_ledger: 123, history_latest_ledger_closed_at: '2026-01-01T00:00:00Z', core_latest_ledger: 124 };
    const fetchFn = jest.fn().mockResolvedValue(okResponse(root));
    await expect(fetchHorizonRoot('https://horizon.example///', { fetchFn })).resolves.toEqual(root);
    expect(fetchFn).toHaveBeenCalledWith('https://horizon.example/', expect.objectContaining({ method: 'GET', headers: { Accept: 'application/json' } }));
  });

  it('returns a root lacking history_latest_ledger_closed_at as-is (callers treat it as unknown)', async () => {
    const fetchFn = jest.fn().mockResolvedValue(okResponse({ history_latest_ledger: 5 }));
    const root = await fetchHorizonRoot('https://horizon.example', { fetchFn });
    expect(root.history_latest_ledger_closed_at).toBeUndefined();
  });

  it('rejects when the body is not JSON', async () => {
    const fetchFn = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError('Unexpected token < in JSON at position 0');
      },
    });
    await expect(fetchHorizonRoot('https://horizon.example', { fetchFn })).rejects.toThrow(SyntaxError);
  });

  it('rejects with the HTTP status on a 5xx', async () => {
    const fetchFn = jest.fn().mockResolvedValue({ ok: false, status: 503, json: async () => ({}) });
    await expect(fetchHorizonRoot('https://horizon.example', { fetchFn })).rejects.toThrow('Horizon root endpoint returned HTTP 503');
  });

  it('rejects with a timeout message when the response is slower than timeoutMs', async () => {
    const fetchFn = jest.fn((_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      }),
    );
    await expect(fetchHorizonRoot('https://horizon.example', { fetchFn, timeoutMs: 20 })).rejects.toThrow('Horizon root endpoint timed out after 20ms');
  });
});

describe('checkLedgerFreshness fails closed with a documented reason, never throws (Issue #1045)', () => {
  const okResponse = (body: unknown): Response =>
    ({ ok: true, status: 200, json: async () => body }) as unknown as Response;

  it('ok: a recently closed ledger is fresh', async () => {
    const fetchFn = jest.fn().mockResolvedValue(okResponse({ history_latest_ledger: 9, history_latest_ledger_closed_at: new Date().toISOString() }));
    await expect(checkLedgerFreshness('https://h', { fetchFn })).resolves.toMatchObject({ status: 'ok', fresh: true, latestLedger: 9 });
  });

  it('stale: an old ledger is reported stale', async () => {
    const fetchFn = jest.fn().mockResolvedValue(okResponse({ history_latest_ledger_closed_at: new Date(Date.now() - 600_000).toISOString() }));
    await expect(checkLedgerFreshness('https://h', { fetchFn, maxLagSeconds: 60 })).resolves.toMatchObject({ status: 'stale', fresh: false, reason: 'stale' });
  });

  it.each([
    ['missing history_latest_ledger_closed_at', async () => okResponse({ history_latest_ledger: 1 }), /history_latest_ledger_closed_at; freshness unknown/, 'missing_closed_at'],
    ['unparseable close time', async () => okResponse({ history_latest_ledger_closed_at: 'not-a-date' }), /could not be parsed/, 'unparseable_closed_at'],
    ['a ledger close time far in the future', async () => okResponse({ history_latest_ledger_closed_at: new Date(Date.now() + 3_600_000).toISOString() }), /in the future/, 'clock_skew'],
    ['a 5xx response', async () => ({ ok: false, status: 502, json: async () => ({}) }) as unknown as Response, /HTTP 502/, 'fetch_failed'],
    ['a non-JSON body', async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('bad json'); } }) as unknown as Response, /bad json/, 'fetch_failed'],
  ])('%s -> fails closed (fresh: false, status "unknown") with a documented reason', async (_name, impl, message, reason) => {
    const result = await checkLedgerFreshness('https://h', { fetchFn: jest.fn(impl) });
    expect(result.status).toBe('unknown');
    if (reason !== 'clock_skew') expect(result.lagSeconds).toBeNull();
    expect(result.message).toMatch(message);
    expect(result.fresh).toBe(false);
    expect(result.reason).toBe(reason);
    expect(FRESHNESS_REASONS).toContain(reason);
    expect(result.message).toMatch(/[Ff]ail(ing|s)? closed/);
  });
});
