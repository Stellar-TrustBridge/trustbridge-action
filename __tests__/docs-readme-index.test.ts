/**
 * Ensures docs/README.md indexes every docs/*.md document, grouped by
 * audience (Users, Integrators, Maintainers), with no broken or missing links
 * (Issue #1176).
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const REQUIRED_AUDIENCES = ['Users', 'Integrators', 'Maintainers'] as const;

export interface DocsIndexAuditResult {
  unlinkedDocs: string[];
  brokenLinks: string[];
  duplicateLinks: string[];
  missingAudiences: string[];
  emptyAudiences: string[];
}

function normalizeRelativeDocTarget(rawHref: string): string | null {
  const withoutFragment = rawHref.split('#')[0]?.trim() ?? '';
  if (!withoutFragment || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(withoutFragment)) {
    return null;
  }
  const normalized = withoutFragment.replace(/^\.\//, '');
  if (!normalized.endsWith('.md') || normalized.includes('/')) {
    return null;
  }
  return normalized;
}

export function auditDocsReadmeIndex(docsDir: string): DocsIndexAuditResult {
  const readmePath = path.join(docsDir, 'README.md');
  if (!fs.existsSync(readmePath)) {
    throw new Error(`Missing docs index at ${readmePath}`);
  }

  const readme = fs.readFileSync(readmePath, 'utf8');
  const actualDocs = fs
    .readdirSync(docsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md') && entry.name !== 'README.md')
    .map((entry) => entry.name)
    .sort();

  // Extract audience sections (`## Users`, `## Integrators`, `## Maintainers`)
  const headingMatches = [...readme.matchAll(/^##\s+([^\n]+)\s*$/gm)];
  const sections = new Map<string, string>();
  for (let i = 0; i < headingMatches.length; i++) {
    const current = headingMatches[i]!;
    const title = current[1]!.trim();
    const start = (current.index ?? 0) + current[0].length;
    const end = i + 1 < headingMatches.length ? (headingMatches[i + 1]!.index ?? readme.length) : readme.length;
    sections.set(title.toLowerCase(), readme.slice(start, end));
  }

  const missingAudiences: string[] = [];
  const emptyAudiences: string[] = [];
  const sectionLinkedDocs: string[] = [];
  const tableRowDocs: string[] = [];

  for (const audience of REQUIRED_AUDIENCES) {
    const body = sections.get(audience.toLowerCase());
    if (body === undefined) {
      missingAudiences.push(audience);
      continue;
    }
    const linksInSection = [...body.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)]
      .map((m) => normalizeRelativeDocTarget(m[1]!))
      .filter((target): target is string => target !== null && target !== 'README.md');
    if (linksInSection.length === 0) {
      emptyAudiences.push(audience);
    }
    sectionLinkedDocs.push(...linksInSection);

    const tableLinks = [...body.matchAll(/^\|[^\n]*?\[[^\]]+\]\(([^)]+)\)/gm)]
      .map((m) => normalizeRelativeDocTarget(m[1]!))
      .filter((target): target is string => target !== null && target !== 'README.md');
    tableRowDocs.push(...tableLinks);
  }

  // Also capture any top-level doc links outside audience sections if audience headings are absent
  const allLinkedTargets =
    sectionLinkedDocs.length > 0
      ? sectionLinkedDocs
      : [...readme.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)]
          .map((m) => normalizeRelativeDocTarget(m[1]!))
          .filter((target): target is string => target !== null && target !== 'README.md');

  const counts = new Map<string, number>();
  for (const target of tableRowDocs) {
    counts.set(target, (counts.get(target) ?? 0) + 1);
  }

  const duplicateLinks = [...counts.entries()]
    .filter(([, count]) => count > 1)
    .map(([doc]) => doc)
    .sort();

  const linkedSet = new Set(allLinkedTargets);
  const actualSet = new Set(actualDocs);

  const unlinkedDocs = actualDocs.filter((doc) => !linkedSet.has(doc));
  const brokenLinks = [...linkedSet].filter((doc) => !actualSet.has(doc)).sort();

  return {
    unlinkedDocs,
    brokenLinks,
    duplicateLinks,
    missingAudiences,
    emptyAudiences,
  };
}

describe('docs/README.md completeness and audience grouping (#1176)', () => {
  const repoDocsDir = path.resolve(__dirname, '..', 'docs');

  it('links every docs/*.md file grouped under Users, Integrators, and Maintainers', () => {
    const result = auditDocsReadmeIndex(repoDocsDir);
    expect(result).toEqual({
      unlinkedDocs: [],
      brokenLinks: [],
      duplicateLinks: [],
      missingAudiences: [],
      emptyAudiences: [],
    });

    const readme = fs.readFileSync(path.join(repoDocsDir, 'README.md'), 'utf8');
    for (const requiredDoc of [
      'SECURITY_POLINRIDER.md',
      'GHES_COMPATIBILITY.md',
      'CRON_REVALIDATION.md',
      'LABEL_GATE_DESIGN.md',
    ]) {
      expect(readme).toContain(`(${requiredDoc})`.replace('(', '(./'));
    }
  });

  it('fails when a newly added docs/*.md file is not linked from docs/README.md', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-docs-unlinked-'));
    try {
      fs.writeFileSync(
        path.join(tmpDir, 'README.md'),
        [
          '# Docs',
          '## Users',
          '- [USAGE.md](./USAGE.md)',
          '## Integrators',
          '- [SCHEMA.md](./SCHEMA.md)',
          '## Maintainers',
          '- [ARCHITECTURE.md](./ARCHITECTURE.md)',
        ].join('\n'),
      );
      for (const name of ['USAGE.md', 'SCHEMA.md', 'ARCHITECTURE.md', 'UNINDEXED_GUIDE.md']) {
        fs.writeFileSync(path.join(tmpDir, name), `# ${name}\n`);
      }

      const result = auditDocsReadmeIndex(tmpDir);
      expect(result.unlinkedDocs).toEqual(['UNINDEXED_GUIDE.md']);
      expect(result.brokenLinks).toEqual([]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('fails when docs/README.md links to a non-existent doc or omits an audience section', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-docs-broken-'));
    try {
      fs.writeFileSync(
        path.join(tmpDir, 'README.md'),
        [
          '# Docs',
          '## Users',
          '- [USAGE.md](./USAGE.md)',
          '- [GHOST_DOC.md](./GHOST_DOC.md)',
          '## Maintainers',
          '',
        ].join('\n'),
      );
      fs.writeFileSync(path.join(tmpDir, 'USAGE.md'), '# Usage\n');

      const result = auditDocsReadmeIndex(tmpDir);
      expect(result.brokenLinks).toEqual(['GHOST_DOC.md']);
      expect(result.missingAudiences).toEqual(['Integrators']);
      expect(result.emptyAudiences).toEqual(['Maintainers']);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
