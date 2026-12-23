/**
 * Issue #1094 — `displayHorizonUrl` host masking and `debug_mode` reveal.
 *
 * A private Horizon mirror's hostname is internal infrastructure, so public
 * comments show only the scheme unless `debug_mode` reveals the host. Even
 * when revealed, an embedded account address must stay redacted.
 */
import { displayHorizonUrl } from '../src/horizon';

const MASK = '••• (set debug_mode: true to reveal)';
// 56-char G-address shape (charset only; redaction does not verify checksums).
const ADDRESS = `GB${'C'.repeat(50)}WXYZ`;
const PRIVATE_HOST = 'horizon.internal.example.corp';

describe('displayHorizonUrl (Issue #1094)', () => {
  describe('host hidden (debug_mode off)', () => {
    it('shows only the https scheme', () => {
      expect(displayHorizonUrl(`https://${PRIVATE_HOST}`, false)).toBe(`https://${MASK}`);
    });

    it('shows only the http scheme for plain-http mirrors', () => {
      expect(displayHorizonUrl(`http://${PRIVATE_HOST}:8000/`, false)).toBe(`http://${MASK}`);
    });

    it('never leaks the host, port, path or an embedded address', () => {
      const out = displayHorizonUrl(`https://${PRIVATE_HOST}:8443/accounts/${ADDRESS}?cursor=1`, false);
      expect(out).toBe(`https://${MASK}`);
      expect(out).not.toContain(PRIVATE_HOST);
      expect(out).not.toContain('8443');
      expect(out).not.toContain(ADDRESS);
    });

    it('masks an unparseable URL without a scheme instead of echoing it', () => {
      const out = displayHorizonUrl('not a url at all', false);
      expect(out).toBe(MASK);
      expect(out).not.toContain('not a url');
    });

    it('masks a host-only string with no scheme', () => {
      expect(displayHorizonUrl(PRIVATE_HOST, false)).toBe(MASK);
    });
  });

  describe('host revealed (debug_mode on)', () => {
    it('shows the full host', () => {
      const out = displayHorizonUrl(`https://${PRIVATE_HOST}`, true);
      expect(out).toContain(PRIVATE_HOST);
      expect(out).not.toContain(MASK);
    });

    it('still redacts an account address embedded in the path', () => {
      const out = displayHorizonUrl(`https://${PRIVATE_HOST}/accounts/${ADDRESS}`, true);
      expect(out).toContain(PRIVATE_HOST);
      expect(out).not.toContain(ADDRESS);
      expect(out).toContain(`${ADDRESS.slice(0, 4)}...${ADDRESS.slice(-4)}`);
    });
  });

  describe('empty input', () => {
    it('returns the empty string unchanged in both modes', () => {
      expect(displayHorizonUrl('', false)).toBe('');
      expect(displayHorizonUrl('', true)).toBe('');
    });
  });
});
