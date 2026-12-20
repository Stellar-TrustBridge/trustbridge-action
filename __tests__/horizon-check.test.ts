/**
 * Tests for Horizon preflight probe and check script behavior.
 */

import { probeHorizonUrl, runHorizonHealthProbe } from '../src/preflight';
import { redactHorizonUrl } from '../src/logger';

describe('Horizon Check & Probe', () => {
  describe('probeHorizonUrl', () => {
    it('returns ok: true when HEAD returns 200', async () => {
      const mockFetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
      });

      const result = await probeHorizonUrl('https://horizon.stellar.org', mockFetch, 1000);
      expect(result).toEqual({ ok: true, reason: 'ok', status: 200 });
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(mockFetch).toHaveBeenCalledWith(
        'https://horizon.stellar.org',
        expect.objectContaining({ method: 'HEAD' }),
      );
    });

    it('retries with GET when HEAD returns 405 (Method Not Allowed)', async () => {
      const mockFetch = jest
        .fn()
        .mockResolvedValueOnce({
          ok: false,
          status: 405,
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
        });

      const result = await probeHorizonUrl('https://horizon.stellar.org', mockFetch, 1000);
      expect(result).toEqual({ ok: true, reason: 'ok', status: 200 });
      expect(mockFetch).toHaveBeenCalledTimes(2);
      expect(mockFetch.mock.calls[0][1].method).toBe('HEAD');
      expect(mockFetch.mock.calls[1][1].method).toBe('GET');
    });

    it('returns ok: false when HEAD fails with >= 400 status', async () => {
      const mockFetch = jest.fn().mockResolvedValueOnce({
        ok: false,
        status: 503,
      });

      const result = await probeHorizonUrl('https://horizon.stellar.org', mockFetch, 1000);
      expect(result.ok).toBe(false);
      expect(result.status).toBe(503);
    });

    it('returns ok: false on timeout (AbortError)', async () => {
      const mockFetch = jest.fn().mockImplementation(() => {
        const err = new Error('The operation was aborted');
        err.name = 'AbortError';
        throw err;
      });

      const result = await probeHorizonUrl('https://horizon.stellar.org', mockFetch, 100);
      expect(result.ok).toBe(false);
      expect(result.reason).toContain('timed out');
    });
  });

  describe('runHorizonHealthProbe (#1040)', () => {
    const url = 'https://horizon.stellar.org';

    it('does not warn for a healthy root response', async () => {
      const fetchImpl = jest.fn().mockResolvedValue({ ok: true, status: 200 });
      const warn = jest.fn();

      await runHorizonHealthProbe({ horizonUrl: url, fetchImpl, warn });

      expect(fetchImpl).toHaveBeenCalledWith(url, expect.objectContaining({ method: 'HEAD' }));
      expect(warn).not.toHaveBeenCalled();
    });

    it('warns with the HTTP status for a non-200 response', async () => {
      const fetchImpl = jest.fn().mockResolvedValue({ ok: false, status: 503 });
      const warn = jest.fn();

      await runHorizonHealthProbe({ horizonUrl: url, fetchImpl, warn });

      expect(warn).toHaveBeenCalledWith(expect.stringContaining('HTTP 503'));
    });

    it('documents a timeout distinctly from an HTTP failure', async () => {
      const error = Object.assign(new Error('aborted'), { name: 'AbortError' });
      const fetchImpl = jest.fn().mockRejectedValue(error);
      const warn = jest.fn();

      await runHorizonHealthProbe({ horizonUrl: url, horizonProbeTimeoutMs: 100, fetchImpl, warn });

      expect(warn).toHaveBeenCalledWith(expect.stringContaining('timed out after 100ms'));
    });

    it('surfaces TLS failures as a distinct warning reason', async () => {
      const fetchImpl = jest.fn().mockRejectedValue(new Error('self-signed certificate'));
      const warn = jest.fn();

      await runHorizonHealthProbe({ horizonUrl: url, fetchImpl, warn });

      expect(warn).toHaveBeenCalledWith(expect.stringContaining('self-signed certificate'));
    });

    it('uses HTTP status, not a JSON body, after falling back from HEAD to GET', async () => {
      const fetchImpl = jest.fn()
        .mockResolvedValueOnce({ ok: false, status: 405 })
        .mockResolvedValueOnce({ ok: true, status: 200, text: async () => '<html>not JSON</html>' });
      const warn = jest.fn();

      await runHorizonHealthProbe({ horizonUrl: url, fetchImpl, warn });

      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(fetchImpl.mock.calls[1][1]).toEqual(expect.objectContaining({ method: 'GET' }));
      expect(warn).not.toHaveBeenCalled();
    });
  });

  describe('URL Redaction Policy', () => {
    it('redacts sensitive account addresses in Horizon URLs', async () => {
      const addr = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
      const url = `https://horizon.stellar.org/accounts/${addr}`;
      const safe = redactHorizonUrl(url);
      expect(safe).not.toContain(addr);
      expect(safe).toContain('GA5Z...KZVN');
    });
  });
});
