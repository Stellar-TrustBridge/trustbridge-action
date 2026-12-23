/**
 * Issue #1097 — `checkToSarifResult` rule, level and location mapping, and
 * redaction of account addresses in the SARIF result.
 */
import {
  CIRCUIT_OPEN_RULE_ID,
  GENERIC_RULE_ID,
  UNAUTHORIZED_TRUSTLINE_RULE_ID,
  checkToSarifResult,
} from '../src/sarif';

const ADDRESS = `GB${'C'.repeat(50)}WXYZ`;
const REDACTED = `${ADDRESS.slice(0, 4)}...${ADDRESS.slice(-4)}`;
const HORIZON = 'https://horizon-testnet.stellar.org';

type Result = {
  ruleId: string;
  level: string;
  message: { text: string };
  locations: Array<{
    physicalLocation: { artifactLocation: { uri: string; description: { text: string } } };
  }>;
  partialFingerprints: Record<string, string>;
  properties: { assetCode: string; checkLabel: string; passed: boolean };
};

function run(label: string, passed: boolean, detail = 'detail', override?: { level: 'error' | 'warning' | 'note'; ruleId: string }) {
  return checkToSarifResult({ label, passed, detail }, 'USDC', HORIZON, ADDRESS, override) as unknown as Result;
}

describe('checkToSarifResult (Issue #1097)', () => {
  describe('level mapping', () => {
    it('maps a passed check to note', () => {
      expect(run('Account funded', true).level).toBe('note');
    });

    it('maps a failed check to error', () => {
      expect(run('Account funded', false).level).toBe('error');
    });

    it('uses the override level (e.g. warning) when one is given', () => {
      const r = run('USDC trustline', true, 'd', { level: 'warning', ruleId: 'TB002' });
      expect(r.level).toBe('warning');
    });
  });

  describe('rule id mapping', () => {
    it.each([
      ['Account funded', 'TB001'],
      ['USDC trustline', 'TB002'],
      ['XLM reserve', 'TB003'],
      ['Horizon availability', 'TB004'],
      ['USDC trustline clawback', 'TB005'],
      ['Something new', GENERIC_RULE_ID],
    ])('maps label %j to %s', (label, ruleId) => {
      expect(run(label, false).ruleId).toBe(ruleId);
    });

    it('prefers the override rule id over the label mapping', () => {
      expect(run('USDC trustline', false, 'd', { level: 'error', ruleId: UNAUTHORIZED_TRUSTLINE_RULE_ID }).ruleId).toBe(
        UNAUTHORIZED_TRUSTLINE_RULE_ID,
      );
      expect(run('Horizon availability', false, 'd', { level: 'error', ruleId: CIRCUIT_OPEN_RULE_ID }).ruleId).toBe(
        CIRCUIT_OPEN_RULE_ID,
      );
    });

    it('changes the fingerprint when the reason code changes but not when the message does', () => {
      const a = checkToSarifResult({ label: 'XLM reserve', passed: false, detail: 'one' }, 'USDC', HORIZON, ADDRESS, undefined, 'R1') as unknown as Result;
      const b = checkToSarifResult({ label: 'XLM reserve', passed: false, detail: 'two' }, 'USDC', HORIZON, ADDRESS, undefined, 'R1') as unknown as Result;
      const c = checkToSarifResult({ label: 'XLM reserve', passed: false, detail: 'one' }, 'USDC', HORIZON, ADDRESS, undefined, 'R2') as unknown as Result;
      expect(a.partialFingerprints).toEqual(b.partialFingerprints);
      expect(a.partialFingerprints).not.toEqual(c.partialFingerprints);
    });
  });

  describe('location mapping', () => {
    it('points the single location at the Horizon URL', () => {
      const r = run('Account funded', false);
      expect(r.locations).toHaveLength(1);
      expect(r.locations[0].physicalLocation.artifactLocation.uri).toBe(HORIZON);
    });

    it('carries the asset code, label and pass state in properties', () => {
      expect(run('USDC trustline', true).properties).toEqual({
        assetCode: 'USDC',
        checkLabel: 'USDC trustline',
        passed: true,
      });
    });
  });

  describe('address redaction', () => {
    it('redacts the account address in the location description', () => {
      const text = run('Account funded', false).locations[0].physicalLocation.artifactLocation.description.text;
      expect(text).not.toContain(ADDRESS);
      expect(text).toBe(`Stellar Horizon endpoint for account ${REDACTED}`);
    });

    it('redacts an address embedded in the check detail', () => {
      const r = run('Account funded', false, `Account ${ADDRESS} is not funded`);
      expect(r.message.text).not.toContain(ADDRESS);
      expect(r.message.text).toBe(`Account ${REDACTED} is not funded`);
    });

    it('leaves a detail without an address unchanged', () => {
      expect(run('XLM reserve', false, 'Balance 1.5 XLM is below 2.5 XLM').message.text).toBe(
        'Balance 1.5 XLM is below 2.5 XLM',
      );
    });
  });
});
