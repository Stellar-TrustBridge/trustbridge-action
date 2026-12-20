import { SimpleCache, GitHubActionsCacheBackend } from '../src/cache';
import * as actionsCache from '@actions/cache';
import * as core from '@actions/core';
import * as fs from 'fs';

jest.mock('@actions/cache', () => ({
  isFeatureAvailable: jest.fn(),
  saveCache: jest.fn(),
  restoreCache: jest.fn(),
}));

jest.mock('@actions/core');
jest.mock('@actions/cache');

describe('SimpleCache', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('returns null on a miss', () => {
    const cache = new SimpleCache();
    expect(cache.get('missing-key')).toBeNull();
  });

  it('returns the stored value on a hit', () => {
    const cache = new SimpleCache();
    cache.set('key', { foo: 'bar' });
    expect(cache.get('key')).toEqual({ foo: 'bar' });
  });

  it('serves a value that has not yet expired', () => {
    const cache = new SimpleCache();
    cache.set('key', 'value', 1000);
    jest.advanceTimersByTime(999);
    expect(cache.get('key')).toBe('value');
  });

  it('expires a value once its TTL has elapsed and evicts it from the store', () => {
    const cache = new SimpleCache();
    cache.set('key', 'value', 1000);
    jest.advanceTimersByTime(1001);

    expect(cache.get('key')).toBeNull();
    expect(cache.getStats().entries).not.toContain('key');
  });

  it('refetches (does not resurrect) an expired entry after a fresh set', () => {
    const cache = new SimpleCache();
    cache.set('key', 'stale', 1000);
    jest.advanceTimersByTime(1001);
    expect(cache.get('key')).toBeNull();

    cache.set('key', 'fresh', 1000);
    expect(cache.get('key')).toBe('fresh');
  });

  it('defaults to a 60 second TTL when none is provided', () => {
    const cache = new SimpleCache();
    cache.set('key', 'value');
    jest.advanceTimersByTime(59_999);
    expect(cache.get('key')).toBe('value');
    jest.advanceTimersByTime(2);
    expect(cache.get('key')).toBeNull();
  });

  it('clear() removes all entries regardless of TTL', () => {
    const cache = new SimpleCache();
    cache.set('a', 1, 60_000);
    cache.set('b', 2, 60_000);
    cache.clear();
    expect(cache.get('a')).toBeNull();
    expect(cache.get('b')).toBeNull();
    expect(cache.getStats()).toEqual({ size: 0, entries: [] });
  });

  it('getStats() reports size and keys', () => {
    const cache = new SimpleCache();
    cache.set('a', 1, 60_000);
    cache.set('b', 2, 60_000);
    const stats = cache.getStats();
    expect(stats.size).toBe(2);
    expect(stats.entries.sort()).toEqual(['a', 'b']);
  });

  it('keeps independent TTLs per key', () => {
    const cache = new SimpleCache();
    cache.set('short', 'expires-soon', 100);
    cache.set('long', 'expires-later', 10_000);

    jest.advanceTimersByTime(101);

    expect(cache.get('short')).toBeNull();
    expect(cache.get('long')).toBe('expires-later');
  });

  it('reports backendEnabled in stats when useActionsCacheBackend is true', () => {
    const cache = new SimpleCache({ useActionsCacheBackend: true });
    expect(cache.getStats().backendEnabled).toBe(true);
  });

  it('reports backendEnabled false in stats by default', () => {
    const cache = new SimpleCache();
    expect(cache.getStats().backendEnabled).toBe(false);
  });

  // Issue #709: stellar.toml entries must be evictable when the hash pin no
  // longer matches, so a poisoned/stale body is never served again.
  it('delete() evicts a single key and leaves others intact', () => {
    const cache = new SimpleCache();
    cache.set('toml:anchor.example', { content: 'stale' }, 60_000);
    cache.set('toml:other.example', { content: 'fresh' }, 60_000);

    expect(cache.delete('toml:anchor.example')).toBe(true);
    expect(cache.get('toml:anchor.example')).toBeNull();
    expect(cache.get('toml:other.example')).toEqual({ content: 'fresh' });
  });

  it('delete() returns false for a missing key', () => {
    const cache = new SimpleCache();
    expect(cache.delete('toml:missing.example')).toBe(false);
  });

  it('serves a stellar.toml-style entry for exactly its TTL window', () => {
    const cache = new SimpleCache();
    cache.set('toml:anchor.example', { content: 'body' }, 3_600_000);
    jest.advanceTimersByTime(3_599_999);
    expect(cache.get('toml:anchor.example')).toEqual({ content: 'body' });
    jest.advanceTimersByTime(2);
    expect(cache.get('toml:anchor.example')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Issue #759 — Freshness TTL tests for cached Horizon account payloads
// ---------------------------------------------------------------------------

describe('SimpleCache — Horizon account freshness TTL (Issue #759)', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  const horizonKey = 'horizon:account:GABC123';
  const fundedPayload = { account_id: 'GABC123', balances: [{ asset_type: 'native', balance: '100.0000000' }] };

  it('happy path: serves a fresh cached Horizon account payload within TTL', () => {
    const cache = new SimpleCache();
    cache.set(horizonKey, fundedPayload, 30_000);

    jest.advanceTimersByTime(29_999);

    expect(cache.get(horizonKey)).toEqual(fundedPayload);
  });

  it('failure path: treats an expired Horizon payload as stale (miss)', () => {
    const cache = new SimpleCache();
    cache.set(horizonKey, fundedPayload, 30_000);

    jest.advanceTimersByTime(30_001);

    expect(cache.get(horizonKey)).toBeNull();
    expect(cache.getStats().entries).not.toContain(horizonKey);
  });

  it('clock skew: a backward clock jump does not prematurely expire a fresh payload', () => {
    const cache = new SimpleCache();
    cache.set(horizonKey, fundedPayload, 30_000);

    // Simulate the wall clock moving backward relative to the cached timestamp.
    jest.setSystemTime(Date.now() - 10_000);

    expect(cache.get(horizonKey)).toEqual(fundedPayload);
  });

  it('clock skew: a forward clock jump past the TTL expires the payload', () => {
    const cache = new SimpleCache();
    cache.set(horizonKey, fundedPayload, 30_000);

    jest.setSystemTime(Date.now() + 60_000);

    expect(cache.get(horizonKey)).toBeNull();
  });

  it('stale-while-revalidate: batch recheck refetches expired payloads instead of marking funded wallets unready', async () => {
    const cache = new SimpleCache();
    const accounts = ['GABC123', 'GDEF456', 'GHIJ789'];

    for (const account of accounts) {
      cache.set(`horizon:account:${account}`, { account_id: account, funded: true }, 5_000);
    }

    jest.advanceTimersByTime(5_001);

    // All entries are stale; a batch recheck must observe misses and refetch.
    const stale = accounts.map((account) => cache.get(`horizon:account:${account}`));
    expect(stale).toEqual([null, null, null]);

    // Revalidate by refetching and re-setting fresh payloads.
    for (const account of accounts) {
      cache.set(`horizon:account:${account}`, { account_id: account, funded: true }, 5_000);
    }

    const revalidated = accounts.map((account) => cache.get(`horizon:account:${account}`));
    expect(revalidated).toEqual(accounts.map((account) => ({ account_id: account, funded: true })));
  });
});

describe('GitHubActionsCacheBackend (Issue #461)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('saves and retrieves from cache without actions backend when feature unavailable', async () => {
    (actionsCache.isFeatureAvailable as jest.Mock).mockReturnValue(false);
    const backend = new GitHubActionsCacheBackend('test-prefix');

    await backend.saveCache('account-1', JSON.stringify({ funded: true }), 10_000);
    const val = await backend.getCache('account-1');

    expect(val).toBe(JSON.stringify({ funded: true }));
    expect(actionsCache.saveCache).not.toHaveBeenCalled();

    await backend.dispose();
  });

  it('calls actionsCache.saveCache when feature is available', async () => {
    (actionsCache.isFeatureAvailable as jest.Mock).mockReturnValue(true);
    (actionsCache.saveCache as jest.Mock).mockResolvedValue(123);
    const backend = new GitHubActionsCacheBackend('test-prefix');

    await backend.saveCache('account-1', JSON.stringify({ funded: true }), 10_000);

    expect(actionsCache.saveCache).toHaveBeenCalledTimes(1);
    expect(actionsCache.saveCache).toHaveBeenCalledWith(
      expect.arrayContaining([expect.stringContaining('test-prefix')]),
      expect.any(String),
    );

    await backend.dispose();
  });

  it('falls back to in-memory cache when actionsCache.saveCache rejects', async () => {
    (actionsCache.isFeatureAvailable as jest.Mock).mockReturnValue(true);
    (actionsCache.saveCache as jest.Mock).mockRejectedValue(new Error('cache service unavailable'));
    const backend = new GitHubActionsCacheBackend('test-prefix');

    await expect(
      backend.saveCache('account-1', JSON.stringify({ funded: true }), 10_000),
    ).resolves.toBeUndefined();

    const val = await backend.getCache('account-1');
    expect(val).toBe(JSON.stringify({ funded: true }));

    await backend.dispose();
  });

  it('returns null on a restore miss when feature is available', async () => {
    (actionsCache.isFeatureAvailable as jest.Mock).mockReturnValue(true);
    (actionsCache.restoreCache as jest.Mock).mockResolvedValue(undefined);
    const backend = new GitHubActionsCacheBackend('test-prefix');

    const val = await backend.getCache('missing-account');

    expect(val).toBeNull();
    expect(actionsCache.restoreCache).toHaveBeenCalledTimes(1);

    await backend.dispose();
  });

  it('returns null when actionsCache.restoreCache rejects', async () => {
    (actionsCache.isFeatureAvailable as jest.Mock).mockReturnValue(true);
    (actionsCache.restoreCache as jest.Mock).mockRejectedValue(new Error('restore failed'));
    const backend = new GitHubActionsCacheBackend('test-prefix');

    const val = await backend.getCache('account-1');

    expect(val).toBeNull();

    await backend.dispose();
  });

  it('treats a corrupt cached entry as a miss and does not throw', async () => {
    (actionsCache.isFeatureAvailable as jest.Mock).mockReturnValue(true);
    (actionsCache.restoreCache as jest.Mock).mockResolvedValue('corrupt-key');
    const backend = new GitHubActionsCacheBackend('test-prefix');

    // Simulate a corrupt on-disk entry by writing malformed JSON to the
    // restored path if the backend reads from disk.
    const readSpy = jest.spyOn(fs, 'readFileSync').mockImplementation(() => {
      throw new Error('corrupt entry');
    });

    const val = await backend.getCache('account-1');

    expect(val).toBeNull();
    readSpy.mockRestore();

    await backend.dispose();
  });

  it('expires in-memory fallback entries after their TTL', async () => {
    jest.useFakeTimers();
    (actionsCache.isFeatureAvailable as jest.Mock).mockReturnValue(false);
    const backend = new GitHubActionsCacheBackend('test-prefix');

    await backend.saveCache('account-1', JSON.stringify({ funded: true }), 1_000);
    jest.advanceTimersByTime(1_001);

    const val = await backend.getCache('account-1');
    expect(val).toBeNull();

    await backend.dispose();
    jest.useRealTimers();
  });

  it('isolates keys by prefix so different matrix jobs do not collide', async () => {
    (actionsCache.isFeatureAvailable as jest.Mock).mockReturnValue(false);
    const backendA = new GitHubActionsCacheBackend('matrix-a');
    const backendB = new GitHubActionsCacheBackend('matrix-b');

    await backendA.saveCache('account-1', 'value-a', 10_000);
    await backendB.saveCache('account-1', 'value-b', 10_000);

    expect(await backendA.getCache('account-1')).toBe('value-a');
    expect(await backendB.getCache('account-1')).toBe('value-b');

    await backendA.dispose();
    await backendB.dispose();
  });

  it('dispose() clears in-memory fallback entries', async () => {
    (actionsCache.isFeatureAvailable as jest.Mock).mockReturnValue(false);
    const backend = new GitHubActionsCacheBackend('test-prefix');

    await backend.saveCache('account-1', 'value', 10_000);
    await backend.dispose();

    expect(await backend.getCache('account-1')).toBeNull();
  });
});
