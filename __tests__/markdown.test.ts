import {
  escapeMarkdownInline,
  inlineCode,
  wrapMarkdownTableCell,
  buildOnboardingChecklist,
  buildAssetTrustlineTable,
  buildAssetChecklist,
  extractChecklistState,
  CHECKLIST_TRUSTLINE_KEY,
  singleLineText,
  tableCellText,
  inlineCodeCell,
  EMPTY_TABLE_CELL_PLACEHOLDER,
} from '../src/markdown';
import { ValidationResult } from '../src/checks';

describe('markdown helpers', () => {
  it('escapes inline markdown control characters', () => {
    expect(escapeMarkdownInline('USDC_TEST')).toBe('USDC\\_TEST');
  });

  it('wraps text in inline code and escapes backticks', () => {
    expect(inlineCode('A`B')).toBe('`A\\`B`');
  });

  it('wraps long table cell text without letting pipes create columns', () => {
    expect(wrapMarkdownTableCell('alpha beta|gamma delta', 10))
      .toBe('alpha<br>beta&#124;gamma<br>delta');
  });

  it('breaks oversized words and rejects invalid column widths', () => {
    expect(wrapMarkdownTableCell('abcdefghijk', 4)).toBe('abcd<br>efgh<br>ijk');
    expect(() => wrapMarkdownTableCell('reason', 0)).toThrow('positive integer');
  });
});

describe('buildOnboardingChecklist', () => {
  const baseOptions = { assetCode: 'USDC', minXlmReserve: 1.5 };

  function result(partial: Partial<ValidationResult>): ValidationResult {
    return {
      valid: false,
      accountFunded: false,
      trustlineExists: false,
      xlmBalance: '0',
      xlmReserveMet: false,
      checks: [],
      ...partial,
    };
  }

  it('renders all unchecked boxes when every check fails', () => {
    const markdown = buildOnboardingChecklist(result({}), baseOptions);
    expect(markdown).toMatchSnapshot();
    expect(markdown).toContain('- [ ] **Fund account**');
    expect(markdown).toContain('- [ ] **Add USDC trustline**');
    expect(markdown).toContain('- [ ] **Verify XLM balance**');
  });

  it('renders a partial checklist when only funding and reserve pass', () => {
    const markdown = buildOnboardingChecklist(
      result({
        accountFunded: true,
        trustlineExists: false,
        xlmReserveMet: true,
        xlmBalance: '5.0000000',
      }),
      baseOptions,
    );
    expect(markdown).toMatchSnapshot();
    expect(markdown).toContain('- [x] **Fund account**');
    expect(markdown).toContain('- [ ] **Add USDC trustline**');
    expect(markdown).toContain('- [x] **Verify XLM balance**');
  });

  it('renders all checked boxes when validation fully passes', () => {
    const markdown = buildOnboardingChecklist(
      result({
        valid: true,
        accountFunded: true,
        trustlineExists: true,
        xlmReserveMet: true,
        xlmBalance: '10.5000000',
      }),
      baseOptions,
    );
    expect(markdown).toMatchSnapshot();
    expect(markdown).toContain('- [x] **Fund account**');
    expect(markdown).toContain('- [x] **Add USDC trustline**');
    expect(markdown).toContain('- [x] **Verify XLM balance**');
  });

  it('escapes asset codes with markdown-sensitive characters', () => {
    const markdown = buildOnboardingChecklist(result({}), {
      assetCode: 'USD_C',
      minXlmReserve: 2,
    });
    expect(markdown).toContain('Add USD\\_C trustline');
  });

  it('links FAQ anchors for each step', () => {
    const markdown = buildOnboardingChecklist(result({}), baseOptions);
    // Anchors must match headings in docs/FAQ.md (Issue #328)
    expect(markdown).toContain('#account-not-funded');
    expect(markdown).toContain('#trustline-missing');
    expect(markdown).toContain('#xlm-reserve-too-low');
  });

  // -------------------------------------------------------------------------
  // Issue #311 — previousChecks persistence
  // -------------------------------------------------------------------------

  describe('previousChecks persistence (Issue #311)', () => {
    it('preserves a manually-checked Fund account box when Horizon still returns 404', () => {
      const previousChecks = new Map<string, boolean>([
        ['Fund account', true],
      ]);
      const markdown = buildOnboardingChecklist(
        result({ accountFunded: false }),
        { ...baseOptions, previousChecks },
      );
      // User manually checked this; should survive even though live result is false
      expect(markdown).toContain('- [x] **Fund account**');
      // Other items follow live result (unchecked)
      expect(markdown).toContain('- [ ] **Add USDC trustline**');
      expect(markdown).toContain('- [ ] **Verify XLM balance**');
    });

    it('preserves a manually-checked trustline box when Horizon says no trustline', () => {
      const previousChecks = new Map<string, boolean>([
        [CHECKLIST_TRUSTLINE_KEY, true],
      ]);
      const markdown = buildOnboardingChecklist(
        result({ trustlineExists: false }),
        { ...baseOptions, previousChecks },
      );
      expect(markdown).toContain('- [x] **Add USDC trustline**');
      expect(markdown).toContain('- [ ] **Fund account**');
      expect(markdown).toContain('- [ ] **Verify XLM balance**');
    });

    it('preserves a manually-checked Verify XLM balance box when reserve not met', () => {
      const previousChecks = new Map<string, boolean>([
        ['Verify XLM balance', true],
      ]);
      const markdown = buildOnboardingChecklist(
        result({ xlmReserveMet: false }),
        { ...baseOptions, previousChecks },
      );
      expect(markdown).toContain('- [x] **Verify XLM balance**');
    });

    it('does NOT un-check a live-passing box even if previousChecks says false', () => {
      // Live result passes — previousChecks=false should not override live truth
      const previousChecks = new Map<string, boolean>([
        ['Fund account', false],
      ]);
      const markdown = buildOnboardingChecklist(
        result({ accountFunded: true }),
        { ...baseOptions, previousChecks },
      );
      expect(markdown).toContain('- [x] **Fund account**');
    });

    it('works with no previousChecks (undefined) — behaves identically to original', () => {
      const withoutPrev = buildOnboardingChecklist(result({}), baseOptions);
      const withUndefined = buildOnboardingChecklist(result({}), {
        ...baseOptions,
        previousChecks: undefined,
      });
      expect(withUndefined).toBe(withoutPrev);
    });

    it('preserves all three boxes when all were manually checked and Horizon fails all', () => {
      const previousChecks = new Map<string, boolean>([
        ['Fund account', true],
        [CHECKLIST_TRUSTLINE_KEY, true],
        ['Verify XLM balance', true],
      ]);
      const markdown = buildOnboardingChecklist(result({}), {
        ...baseOptions,
        previousChecks,
      });
      expect(markdown).toContain('- [x] **Fund account**');
      expect(markdown).toContain('- [x] **Add USDC trustline**');
      expect(markdown).toContain('- [x] **Verify XLM balance**');
    });
  });
});

// ---------------------------------------------------------------------------
// extractChecklistState (Issue #311)
// ---------------------------------------------------------------------------

describe('extractChecklistState', () => {
  // Helper: build a minimal comment body containing an onboarding checklist
  function makeBody(
    fund: boolean,
    trustline: boolean,
    reserve: boolean,
    assetCode = 'USDC',
  ): string {
    return [
      '## TrustBridge — Stellar Account Check',
      '',
      '### Onboarding checklist',
      '',
      '_Complete these steps in order._',
      '',
      `- [${fund ? 'x' : ' '}] **Fund account** — Activate the account with XLM.`,
      `- [${trustline ? 'x' : ' '}] **Add ${assetCode} trustline** — Configure the asset trustline.`,
      `- [${reserve ? 'x' : ' '}] **Verify XLM balance** — Meet the reserve.`,
      '',
      '### Another section',
      '',
      '- [ ] **Some unrelated item**',
    ].join('\n');
  }

  it('extracts all unchecked state from a fully unchecked checklist', () => {
    const state = extractChecklistState(makeBody(false, false, false));
    expect(state.get('Fund account')).toBe(false);
    expect(state.get(CHECKLIST_TRUSTLINE_KEY)).toBe(false);
    expect(state.get('Verify XLM balance')).toBe(false);
  });

  it('extracts all checked state from a fully checked checklist', () => {
    const state = extractChecklistState(makeBody(true, true, true));
    expect(state.get('Fund account')).toBe(true);
    expect(state.get(CHECKLIST_TRUSTLINE_KEY)).toBe(true);
    expect(state.get('Verify XLM balance')).toBe(true);
  });

  it('extracts partial checked state', () => {
    const state = extractChecklistState(makeBody(true, false, true));
    expect(state.get('Fund account')).toBe(true);
    expect(state.get(CHECKLIST_TRUSTLINE_KEY)).toBe(false);
    expect(state.get('Verify XLM balance')).toBe(true);
  });

  it('returns empty map for empty string', () => {
    expect(extractChecklistState('').size).toBe(0);
  });

  it('returns empty map when Onboarding checklist header is absent', () => {
    const body = '- [x] **Fund account** — something\n';
    // No "### Onboarding checklist" header → should not match
    expect(extractChecklistState(body).size).toBe(0);
  });

  it('does not read items from sections after the checklist', () => {
    const body = makeBody(false, false, false);
    const state = extractChecklistState(body);
    // The "Some unrelated item" from "### Another section" should not be in the map
    expect(state.has('Some unrelated item')).toBe(false);
    expect(state.size).toBe(3);
  });

  it('handles different asset codes in trustline label', () => {
    const state = extractChecklistState(makeBody(false, true, false, 'yXLM'));
    expect(state.get(CHECKLIST_TRUSTLINE_KEY)).toBe(true);
  });

  it('handles asset codes with escaped markdown characters', () => {
    // buildOnboardingChecklist escapes USD_C → USD\_C, but GitHub renders it
    // as USD_C to viewers. The raw body has USD\_C — this should still match.
    const body = makeBody(false, true, false, 'USD\\_C');
    const state = extractChecklistState(body);
    // USD\_C is ASCII printable — the trustline key should be extracted
    expect(state.get(CHECKLIST_TRUSTLINE_KEY)).toBe(true);
  });

  it('rejects trustline labels with non-ASCII characters (injection guard)', () => {
    const maliciousBody = [
      '### Onboarding checklist',
      '',
      // Attempt to inject a multi-line label with a control character
      '- [x] **Add USDC\u0001 trustline** — Configure.',
    ].join('\n');
    const state = extractChecklistState(maliciousBody);
    // Control char in label — should not produce a trustline entry
    expect(state.has(CHECKLIST_TRUSTLINE_KEY)).toBe(false);
  });

  it('returns a new Map on each call (no shared state)', () => {
    const body = makeBody(true, true, true);
    const s1 = extractChecklistState(body);
    const s2 = extractChecklistState(body);
    expect(s1).not.toBe(s2);
    s1.set('Fund account', false);
    expect(s2.get('Fund account')).toBe(true);
  });

  it('is safe when called with null-like value (type coercion guard)', () => {
    // Should not throw even with unexpected inputs
    expect(() => extractChecklistState(undefined as unknown as string)).not.toThrow();
    expect(extractChecklistState(undefined as unknown as string).size).toBe(0);
  });

  it('round-trips: build then extract produces consistent state', () => {
    // Build a checklist via buildOnboardingChecklist, then extract from it
    const rendered = buildOnboardingChecklist(
      {
        valid: false,
        accountFunded: true,
        trustlineExists: false,
        xlmBalance: '5',
        xlmReserveMet: true,
        checks: [],
      },
      { assetCode: 'USDC', minXlmReserve: 1.5 },
    );
    const state = extractChecklistState(rendered);
    expect(state.get('Fund account')).toBe(true);
    expect(state.get(CHECKLIST_TRUSTLINE_KEY)).toBe(false);
    expect(state.get('Verify XLM balance')).toBe(true);
  });

  it('round-trips with a non-trivial asset code (e.g. yXLM)', () => {
    const rendered = buildOnboardingChecklist(
      {
        valid: false,
        accountFunded: false,
        trustlineExists: true,
        xlmBalance: '0',
        xlmReserveMet: false,
        checks: [],
      },
      { assetCode: 'yXLM', minXlmReserve: 1.5 },
    );
    const state = extractChecklistState(rendered);
    expect(state.get(CHECKLIST_TRUSTLINE_KEY)).toBe(true);
    expect(state.get('Fund account')).toBe(false);
    expect(state.get('Verify XLM balance')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Issue #436 — localized onboarding checklist
// ---------------------------------------------------------------------------

describe('Issue #436 — localized onboarding checklist', () => {
  const partial: ValidationResult = {
    valid: false,
    accountFunded: true,
    trustlineExists: false,
    xlmBalance: '5.0000000',
    xlmReserveMet: true,
    checks: [],
  };

  it('renders English labels by default', () => {
    const markdown = buildOnboardingChecklist(partial, {
      assetCode: 'USDC',
      minXlmReserve: 1.5,
    });
    expect(markdown).toContain('### Onboarding checklist');
    expect(markdown).toContain('**Fund account**');
    expect(markdown).toContain('**Add USDC trustline**');
    expect(markdown).toContain('**Verify XLM balance**');
  });

  it('renders Spanish labels when locale is es', () => {
    const markdown = buildOnboardingChecklist(partial, {
      assetCode: 'USDC',
      minXlmReserve: 1.5,
      locale: 'es',
    });
    expect(markdown).toContain('### Lista de incorporación');
    expect(markdown).toContain('**Financiar la cuenta**');
    expect(markdown).toContain('**Añadir línea de confianza USDC**');
    expect(markdown).toContain('**Verificar saldo XLM**');
    // No English checklist copy should leak into a translated comment.
    expect(markdown).not.toContain('Onboarding checklist');
    expect(markdown).not.toContain('**Fund account**');
  });

  it('renders Portuguese labels when locale is pt', () => {
    const markdown = buildOnboardingChecklist(partial, {
      assetCode: 'USDC',
      minXlmReserve: 1.5,
      locale: 'pt',
    });
    expect(markdown).toContain('### Lista de integração');
    expect(markdown).toContain('**Financiar a conta**');
    expect(markdown).toContain('**Adicionar linha de confiança USDC**');
    expect(markdown).toContain('**Verificar saldo XLM**');
  });

  it('renders a non-English snapshot for a failing account', () => {
    const markdown = buildOnboardingChecklist(
      {
        valid: false,
        accountFunded: false,
        trustlineExists: false,
        xlmBalance: '0',
        xlmReserveMet: false,
        checks: [],
      },
      { assetCode: 'USDC', minXlmReserve: 1.5, locale: 'es' },
    );
    expect(markdown).toMatchSnapshot();
  });

  it('falls back to English for an unsupported locale', () => {
    const markdown = buildOnboardingChecklist(partial, {
      assetCode: 'USDC',
      minXlmReserve: 1.5,
      locale: 'zz',
    });
    expect(markdown).toContain('**Fund account**');
  });

  // -- locale-resilient extraction ------------------------------------------

  it('extracts state from a Spanish checklist (state survives locale switches)', () => {
    const spanish = buildOnboardingChecklist(partial, {
      assetCode: 'USDC',
      minXlmReserve: 1.5,
      locale: 'es',
    });
    const state = extractChecklistState(spanish);
    expect(state.get('Fund account')).toBe(true);
    expect(state.get(CHECKLIST_TRUSTLINE_KEY)).toBe(false);
    expect(state.get('Verify XLM balance')).toBe(true);
  });

  it('extracts state from a Japanese checklist', () => {
    const japanese = buildOnboardingChecklist(partial, {
      assetCode: 'USDC',
      minXlmReserve: 1.5,
      locale: 'ja',
    });
    const state = extractChecklistState(japanese);
    expect(state.get('Fund account')).toBe(true);
    expect(state.get(CHECKLIST_TRUSTLINE_KEY)).toBe(false);
    expect(state.get('Verify XLM balance')).toBe(true);
  });

  it('preserves a manually-checked box across a locale switch (es -> en)', () => {
    // A contributor ticks the trustline box on the Spanish comment, then the
    // workflow switches to English. The tick must survive.
    const previous = buildOnboardingChecklist(partial, {
      assetCode: 'USDC',
      minXlmReserve: 1.5,
      locale: 'es',
    });
    const previousChecks = extractChecklistState(previous);
    previousChecks.set(CHECKLIST_TRUSTLINE_KEY, true);

    const english = buildOnboardingChecklist(partial, {
      assetCode: 'USDC',
      minXlmReserve: 1.5,
      locale: 'en',
      previousChecks,
    });
    expect(english).toContain('- [x] **Add USDC trustline**');
  });

  it('restricts extraction to a single locale when asked', () => {
    const spanish = buildOnboardingChecklist(partial, {
      assetCode: 'USDC',
      minXlmReserve: 1.5,
      locale: 'es',
    });
    // Restricting to 'en' must not match Spanish labels.
    expect(extractChecklistState(spanish, { locale: 'en' }).size).toBe(0);
    expect(extractChecklistState(spanish, { locale: 'es' }).size).toBe(3);
  });

  it('round-trips for every supported locale', () => {
    for (const locale of ['en', 'es', 'pt', 'ja', 'fr', 'de'] as const) {
      const rendered = buildOnboardingChecklist(partial, {
        assetCode: 'USDC',
        minXlmReserve: 1.5,
        locale,
      });
      const state = extractChecklistState(rendered);
      expect([locale, state.get('Fund account')]).toEqual([locale, true]);
      expect([locale, state.get(CHECKLIST_TRUSTLINE_KEY)]).toEqual([locale, false]);
      expect([locale, state.get('Verify XLM balance')]).toEqual([locale, true]);
    }
  });

  it('does not treat an unrelated localized section as the checklist', () => {
    const body = [
      '### Lista de incorporación',
      '',
      '_Complete these steps in order._',
      '',
      '- [x] **Financiar la cuenta** — Activa la cuenta con XLM.',
    ].join('\n');
    const state = extractChecklistState(body);
    expect(state.get('Fund account')).toBe(true);
    expect(state.size).toBe(1);
  });
});

describe('buildAssetTrustlineTable (Issue #552)', () => {
  const issuer = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';

  it('returns empty string for empty/missing rows (no empty section)', () => {
    expect(buildAssetTrustlineTable([])).toBe('');
    expect(buildAssetTrustlineTable(undefined as unknown as Parameters<typeof buildAssetTrustlineTable>[0])).toBe('');
  });

  it('renders heading, table header, and one row per asset', () => {
    const md = buildAssetTrustlineTable([
      { assetCode: 'EURC', assetIssuer: issuer, trustlineExists: true, balance: '12.5000000' },
      { assetCode: 'FOO', assetIssuer: issuer, trustlineExists: false, balance: '0' },
    ]);

    expect(md).toContain('### Asset trustlines');
    expect(md).toContain('| Asset | Trustline | Balance | Issuer |');
    expect(md).toContain('| EURC | ✅ exists | `12.5000000` |');
    expect(md).toContain('| FOO | ❌ missing | `0` — no trustline |');
  });

  it('shortens long issuers and escapes markdown in asset codes', () => {
    const md = buildAssetTrustlineTable([
      { assetCode: 'A|B', assetIssuer: issuer, trustlineExists: true, balance: '1.0000000' },
    ]);

    // Pipe escaped so the table row cannot break out of its column.
    expect(md).toContain('A\\|B');
    expect(md).toContain(`${issuer.slice(0, 4)}…${issuer.slice(-4)}`);
    expect(md).not.toContain(issuer);
  });

  it('supports a custom heading', () => {
    const md = buildAssetTrustlineTable(
      [{ assetCode: 'EURC', assetIssuer: issuer, trustlineExists: true, balance: '1.0000000' }],
      { heading: 'Trustlines de activos' },
    );
    expect(md).toContain('### Trustlines de activos');
  });
});

// ---------------------------------------------------------------------------
// buildAssetChecklist deepLink hardening (Issue #853)
//
// `deepLink` is rendered as raw, unescaped `[remediation](${deepLink})`
// Markdown. A malicious or malformed value here is both an open-redirect
// risk and a Markdown-injection risk (an unescaped `)` ends the link early
// and lets the remainder of the string inject arbitrary Markdown into the
// posted comment).
// ---------------------------------------------------------------------------

describe('buildAssetChecklist (Issue #717)', () => {
  const issuer = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';

  it('returns empty string for empty/missing rows', () => {
    expect(buildAssetChecklist([])).toBe('');
    expect(buildAssetChecklist(undefined as unknown as Parameters<typeof buildAssetChecklist>[0])).toBe('');
  });

  it('renders a passed and a failed row', () => {
    const md = buildAssetChecklist([
      { assetCode: 'EURC', assetIssuer: issuer, trustlineExists: true, balance: '1.0' },
      { assetCode: 'FOO', assetIssuer: issuer, trustlineExists: false, balance: '0' },
    ]);
    expect(md).toContain('### Asset checklist');
    expect(md).toContain('- [x] ✅ `EURC`');
    expect(md).toContain('- [ ] ❌ `FOO`');
  });

  it('renders a remediation link for a failed row with a safe https deepLink', () => {
    const md = buildAssetChecklist([
      {
        assetCode: 'FOO',
        assetIssuer: issuer,
        trustlineExists: false,
        balance: '0',
        deepLink: 'https://stellar.expert/explorer/public/asset/FOO',
      },
    ]);
    expect(md).toContain('[remediation](https://stellar.expert/explorer/public/asset/FOO)');
  });

  it.each([
    'javascript:alert(document.cookie)',
    'data:text/html,<script>alert(1)</script>',
    'http://evil.example.com/phish',
    'https://127.0.0.1/internal',
    'https://169.254.169.254/latest/meta-data/',
    'https://user:pass@evil.example.com/',
    'https://evil.example.com/x)[click here](https://also-evil.example.com',
    'not a url',
  ])('omits the remediation link entirely for malicious deepLink %j', (maliciousLink) => {
    const md = buildAssetChecklist([
      { assetCode: 'FOO', assetIssuer: issuer, trustlineExists: false, balance: '0', deepLink: maliciousLink },
    ]);
    expect(md).not.toContain('remediation');
    expect(md).not.toContain('javascript:');
    expect(md).not.toContain('<script>');
    expect(md).not.toContain(maliciousLink);
  });

  it('never renders a remediation link for a passed row, even with a deepLink set', () => {
    const md = buildAssetChecklist([
      {
        assetCode: 'EURC',
        assetIssuer: issuer,
        trustlineExists: true,
        balance: '1.0',
        deepLink: 'https://stellar.expert/explorer/public/asset/EURC',
      },
    ]);
    expect(md).not.toContain('remediation');
  });

  it('dedupes repeated assetCode/assetIssuer pairs, keeping the first occurrence', () => {
    const md = buildAssetChecklist([
      { assetCode: 'FOO', assetIssuer: issuer, trustlineExists: false, balance: '0' },
      { assetCode: 'FOO', assetIssuer: issuer, trustlineExists: true, balance: '5.0' },
    ]);
    const lines = md.split('\n').filter((l) => l.startsWith('- ['));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('❌');
  });

  it('matches the golden snapshot for a mixed-outcome checklist with a malicious deepLink', () => {
    const md = buildAssetChecklist([
      { assetCode: 'EURC', assetIssuer: issuer, trustlineExists: true, balance: '1.0' },
      {
        assetCode: 'FOO',
        assetIssuer: issuer,
        trustlineExists: false,
        balance: '0',
        deepLink: 'javascript:alert(1)',
      },
      {
        assetCode: 'BAR',
        assetIssuer: issuer,
        trustlineExists: false,
        balance: '0',
        deepLink: 'https://stellar.expert/explorer/public/asset/BAR',
      },
    ]);

    expect(md).toMatchSnapshot();
  });
});

// ---------------------------------------------------------------------------
// buildAssetTrustlineTable long-table truncation (Issue #860)
// ---------------------------------------------------------------------------

describe('buildAssetTrustlineTable truncation (Issue #860)', () => {
  const issuer = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';

  function makeRows(count: number) {
    return Array.from({ length: count }, (_, i) => ({
      assetCode: `A${i}`,
      assetIssuer: issuer,
      trustlineExists: i % 2 === 0,
      balance: i % 2 === 0 ? `${i}.0000000` : '0',
    }));
  }

  it('does not truncate when rows are at or under the default cap (50)', () => {
    const md = buildAssetTrustlineTable(makeRows(50));
    expect(md).not.toContain('more asset');
    // All 50 rows present.
    for (let i = 0; i < 50; i++) {
      expect(md).toContain(`| A${i} |`);
    }
  });

  it('truncates to the default cap (50) and appends an accessible summary line', () => {
    const md = buildAssetTrustlineTable(makeRows(237));
    const lines = md.split('\n');
    const rowLines = lines.filter((l) => l.startsWith('| A') && !l.startsWith('| Asset'));

    expect(rowLines).toHaveLength(50);
    // First 50 rows (stable order), not an arbitrary subset.
    expect(rowLines[0]).toContain('| A0 |');
    expect(rowLines[49]).toContain('| A49 |');
    expect(md).not.toContain('| A50 |');

    // Summary is a plain paragraph *after* the table — not an extra row —
    // so it never breaks the table's column count and reads sequentially
    // for a screen reader.
    expect(md).toContain('_…and **187** more assets not shown (showing 50 of 237).');
    const tableEnd = lines.findIndex((l) => l.startsWith('| A49'));
    const summaryLine = lines.findIndex((l) => l.includes('more assets not shown'));
    expect(summaryLine).toBeGreaterThan(tableEnd);
  });

  it('keeps the Trustline (status) column intact for every visible row when truncated', () => {
    const md = buildAssetTrustlineTable(makeRows(60));
    const rowLines = md.split('\n').filter((l) => l.startsWith('| A') && !l.startsWith('| Asset'));
    expect(rowLines).toHaveLength(50);
    for (const line of rowLines) {
      expect(line).toMatch(/✅ exists|❌ missing/);
    }
  });

  it('uses singular wording for exactly one hidden row', () => {
    const md = buildAssetTrustlineTable(makeRows(51));
    expect(md).toContain('_…and **1** more asset not shown (showing 50 of 51).');
  });

  it('honors a custom maxRows option', () => {
    const md = buildAssetTrustlineTable(makeRows(10), { maxRows: 3 });
    const rowLines = md.split('\n').filter((l) => l.startsWith('| A') && !l.startsWith('| Asset'));
    expect(rowLines).toHaveLength(3);
    expect(md).toContain('_…and **7** more assets not shown (showing 3 of 10).');
  });

  it('matches the golden snapshot for a truncated table', () => {
    const md = buildAssetTrustlineTable(makeRows(4), { maxRows: 2 });
    expect(md).toMatchSnapshot();
  });
});

describe('table cell hardening (Issue #921)', () => {
  const columnCount = (row: string): number => row.split(/(?<!\\)\|/).length - 2;

  it('renders blank and missing values as the placeholder, never an empty cell', () => {
    expect(tableCellText('')).toBe(EMPTY_TABLE_CELL_PLACEHOLDER);
    expect(tableCellText('   ')).toBe(EMPTY_TABLE_CELL_PLACEHOLDER);
    expect(tableCellText(undefined)).toBe(EMPTY_TABLE_CELL_PLACEHOLDER);
    expect(tableCellText(null, '_none_')).toBe('_none_');
    expect(inlineCodeCell('')).toBe(EMPTY_TABLE_CELL_PLACEHOLDER);
  });

  it('escapes pipes and collapses line breaks so a value cannot add columns', () => {
    expect(tableCellText('a|b')).toBe('a\\|b');
    expect(tableCellText('line one\nline two\r\n')).toBe('line one line two');
    expect(inlineCodeCell('x|y')).toBe('`x\\|y`');
  });

  it('keeps every row at four columns for empty, piped and multi-line asset fields', () => {
    const table = buildAssetTrustlineTable([
      { assetCode: '', assetIssuer: 'GABCDEFGHIJKLMNOPQRSTUVWXYZ234567ABCDEFGHIJKLMNOPQRSTUVWX', trustlineExists: true, balance: '1.0000000' },
      { assetCode: 'FOO|BAR', assetIssuer: '', trustlineExists: false, balance: '0' },
      { assetCode: 'BAZ\nQUX', assetIssuer: 'GA5Z', trustlineExists: true, balance: '' },
    ]);
    const rows = table
      .split('\n')
      .filter((line) => line.startsWith('| ') && !line.startsWith('| Asset') && !line.startsWith('| ---'));
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(columnCount(row)).toBe(4);
    }
    expect(table).not.toContain('``');
    expect(rows[0]).toContain(`| ${EMPTY_TABLE_CELL_PLACEHOLDER} | ✅ exists |`);
    expect(rows[1]).toContain('FOO\\|BAR');
    expect(rows[2]).toContain('| BAZ QUX | ✅ exists | _unknown_ | `GA5Z` |');
  });

  it('leaves well-formed rows unchanged', () => {
    const table = buildAssetTrustlineTable([
      { assetCode: 'EURC', assetIssuer: 'GCQTAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAKRR2', trustlineExists: true, balance: '12.5000000' },
    ]);
    expect(table).toContain('| EURC | ✅ exists | `12.5000000` | `GCQT…KRR2` |');
  });
});

// ---------------------------------------------------------------------------
// Issue #1054 — checklist label keys golden contract
// ---------------------------------------------------------------------------
import * as fsGolden from 'fs';
import * as pathGolden from 'path';
import {
  CHECKLIST_FUND_KEY as G_FUND,
  CHECKLIST_RESERVE_KEY as G_RESERVE,
  CHECKLIST_LABEL_KEYS as G_KEYS,
  CHECKLIST_TRUSTLINE_LABEL_PREFIX as G_PREFIX,
  CHECKLIST_TRUSTLINE_LABEL_SUFFIX as G_SUFFIX,
  CHECKLIST_TRUSTLINE_KEY as G_TL_KEY,
} from '../src/markdown';

describe('checklist label keys golden (Issue #1054)', () => {
  const rootDir = pathGolden.resolve(__dirname, '..');
  const golden = JSON.parse(
    fsGolden.readFileSync(pathGolden.join(__dirname, 'fixtures/checklist-label-keys.golden.json'), 'utf8'),
  ) as Record<string, unknown>;
  const guide = fsGolden.readFileSync(pathGolden.join(rootDir, 'docs/COMMENT_GUIDE.md'), 'utf8');
  const breaking = fsGolden.readFileSync(pathGolden.join(rootDir, 'docs/BREAKING_CHANGES.md'), 'utf8');

  it('runtime constants equal the golden fixture', () => {
    expect({
      CHECKLIST_FUND_KEY: G_FUND,
      CHECKLIST_RESERVE_KEY: G_RESERVE,
      CHECKLIST_LABEL_KEYS: [...G_KEYS],
      CHECKLIST_TRUSTLINE_LABEL_PREFIX: G_PREFIX,
      CHECKLIST_TRUSTLINE_LABEL_SUFFIX: G_SUFFIX,
      CHECKLIST_TRUSTLINE_KEY: G_TL_KEY,
    }).toEqual({ ...golden, _comment: undefined });
  });

  it('failure path: a renamed key is detected by the golden comparison', () => {
    const renamed: string[] = [...G_KEYS];
    renamed[0] = 'Fund wallet';
    expect(renamed).not.toEqual(golden['CHECKLIST_LABEL_KEYS']);
  });

  it('failure path: every golden key is documented in COMMENT_GUIDE.md and BREAKING_CHANGES.md', () => {
    const values = Object.entries(golden)
      .filter(([k]) => k !== '_comment')
      .flatMap(([, v]) => (Array.isArray(v) ? v : [v])) as string[];
    expect(values.length).toBeGreaterThan(0);
    for (const value of values) {
      expect(guide).toContain(value);
      expect(breaking).toContain(value);
    }
    expect(guide).toContain('Checklist label keys');
    expect(breaking).toContain('## Checklist label keys');
  });

  it('the key set stays unique and non-empty', () => {
    expect(new Set(G_KEYS).size).toBe(G_KEYS.length);
    for (const k of G_KEYS) expect(k.trim()).not.toBe('');
  });
});

// ---------------------------------------------------------------------------
// Issue #1096 — singleLineText newline collapsing in comment tables
// ---------------------------------------------------------------------------
describe('singleLineText (Issue #1096)', () => {
  it('happy path: collapses LF, CR, CRLF, and repeated newline runs with surrounding whitespace to single spaces', () => {
    expect(singleLineText('line1\nline2')).toBe('line1 line2');
    expect(singleLineText('line1\r\nline2\r\nline3')).toBe('line1 line2 line3');
    expect(singleLineText('line1\rline2')).toBe('line1 line2');
    expect(singleLineText('  first  \r\n\t  second \n\n  third  ')).toBe('first second third');
    expect(singleLineText('\r\n  leading and trailing  \n\r')).toBe('leading and trailing');
  });

  it('returns empty string for null, undefined, empty string, and whitespace/newline-only input', () => {
    expect(singleLineText(undefined)).toBe('');
    expect(singleLineText(null)).toBe('');
    expect(singleLineText('')).toBe('');
    expect(singleLineText('   \t\r\n\n  ')).toBe('');
  });

  it('stringifies numeric and boolean primitives without dropping falsy values like 0 or false', () => {
    expect(singleLineText(0)).toBe('0');
    expect(singleLineText(42)).toBe('42');
    expect(singleLineText(1.5)).toBe('1.5');
    expect(singleLineText(-0.25)).toBe('-0.25');
    expect(singleLineText(false)).toBe('false');
    expect(singleLineText(true)).toBe('true');
  });

  it('preserves already-escaped pipes without double-escaping when collapsing newlines', () => {
    expect(singleLineText('USDC \\| XLM\r\nready')).toBe('USDC \\| XLM ready');
    expect(singleLineText('raw | pipe\nnext')).toBe('raw | pipe next');
  });

  it('prevents embedded CRLF/LF payloads from splitting comment table rows in tableCellText and buildAssetTrustlineTable', () => {
    expect(tableCellText('row1\r\n| injected | col |\nend')).toBe('row1 \\| injected \\| col \\| end');
    expect(tableCellText(undefined)).toBe(EMPTY_TABLE_CELL_PLACEHOLDER);
    expect(tableCellText('\r\n\t ')).toBe(EMPTY_TABLE_CELL_PLACEHOLDER);

    const table = buildAssetTrustlineTable([
      {
        assetCode: 'US\r\nDC',
        assetIssuer: 'GCQTAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAKRR2\r\nINJECT',
        trustlineExists: true,
        balance: '10.0\n20.0',
      },
    ]);
    const dataRows = table
      .split('\n')
      .filter((line) => line.startsWith('| ') && !line.startsWith('| Asset ') && !line.startsWith('| ---'));
    expect(dataRows).toHaveLength(1);
    expect(dataRows[0]).toContain('US DC');
    expect(dataRows[0]).toContain('`10.0 20.0`');
  });
});
