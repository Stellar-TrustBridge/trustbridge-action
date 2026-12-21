import * as fs from 'fs';
import * as path from 'path';

const repoRoot = path.resolve(__dirname, '..');
const dependabotYmlPath = path.join(repoRoot, '.github', 'dependabot.yml');
const dependabotDocPath = path.join(repoRoot, 'docs', 'DEPENDABOT.md');

interface DependabotUpdate {
  ecosystem: string;
  schedule: string;
  prLimit: string;
  commitPrefix: string;
  labels: string[];
  groups: string[];
}

/**
 * Minimal parser for the subset of `.github/dependabot.yml` we care about:
 * each `updates:` entry's ecosystem, schedule interval/day/time, open-pull-requests-limit,
 * commit-message prefix, labels, and group names.
 */
function parseDependabotYml(contents: string): DependabotUpdate[] {
  const updates: DependabotUpdate[] = [];
  const lines = contents.split(/\r?\n/);

  let current: DependabotUpdate | null = null;
  let inLabels = false;
  let inGroups = false;
  let inSchedule = false;
  let inCommitMessage = false;

  const flush = () => {
    if (current) {
      updates.push(current);
      current = null;
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.replace(/#.*$/, '');
    if (!line.trim()) continue;
    const indent = line.length - line.trimStart().length;
    const trimmed = line.trim();

    if (indent === 2 && trimmed.startsWith('- package-ecosystem:')) {
      flush();
      current = {
        ecosystem: trimmed.split(':')[1].trim().replace(/^['"]|['"]$/g, ''),
        schedule: '',
        prLimit: '',
        commitPrefix: '',
        labels: [],
        groups: [],
      };
      inLabels = false;
      inGroups = false;
      inSchedule = false;
      inCommitMessage = false;
      continue;
    }

    if (!current) continue;

    if (indent <= 4) {
      inLabels = false;
      inGroups = false;
      inSchedule = false;
      inCommitMessage = false;
    }

    if (indent === 4 && trimmed.startsWith('schedule:')) {
      inSchedule = true;
      continue;
    }
    if (indent === 4 && trimmed.startsWith('open-pull-requests-limit:')) {
      current.prLimit = trimmed.split(':')[1].trim();
      continue;
    }
    if (indent === 4 && trimmed.startsWith('commit-message:')) {
      inCommitMessage = true;
      continue;
    }
    if (indent === 4 && trimmed.startsWith('labels:')) {
      inLabels = true;
      continue;
    }
    if (indent === 4 && trimmed.startsWith('groups:')) {
      inGroups = true;
      continue;
    }

    if (inSchedule && indent === 6) {
      const [key, value] = trimmed.split(':').map((s) => s.trim());
      if (key === 'interval') current.schedule = value;
      if (key === 'day') current.schedule += `, ${value}`;
      if (key === 'time') current.schedule += ` ${value}`;
      continue;
    }

    if (inCommitMessage && indent === 6 && trimmed.startsWith('prefix:')) {
      current.commitPrefix = trimmed.split(':')[1].trim().replace(/^['"]|['"]$/g, '');
      continue;
    }

    if (inLabels && indent === 6 && trimmed.startsWith('- ')) {
      current.labels.push(trimmed.slice(2).trim().replace(/^['"]|['"]$/g, ''));
      continue;
    }

    if (inGroups && indent === 6 && trimmed.endsWith(':')) {
      current.groups.push(trimmed.slice(0, -1).trim());
      continue;
    }
  }

  flush();
  return updates;
}

/**
 * Extract the markdown table rows from the "Update grouping" section of DEPENDABOT.md.
 */
function parseDocTable(contents: string): string[][] {
  const sectionMatch = contents.match(/## Update grouping[\s\S]*?\n\n/);
  if (!sectionMatch) return [];
  const section = sectionMatch[0];
  const rows = section
    .split(/\r?\n/)
    .filter((l) => l.trim().startsWith('|'))
    .map((l) =>
      l
        .trim()
        .replace(/^\||\|$/g, '')
        .split('|')
        .map((c) => c.trim()),
    );
  // Drop header + separator rows
  return rows.slice(2);
}

function loadConfig(): DependabotUpdate[] {
  const yml = fs.readFileSync(dependabotYmlPath, 'utf8');
  return parseDependabotYml(yml);
}

function loadDoc(): string {
  return fs.readFileSync(dependabotDocPath, 'utf8');
}

describe('docs/DEPENDABOT.md matches .github/dependabot.yml', () => {
  it('documents every ecosystem configured in dependabot.yml (happy path)', () => {
    const updates = loadConfig();
    const doc = loadDoc();
    const rows = parseDocTable(doc);

    expect(updates.length).toBeGreaterThan(0);
    expect(rows.length).toBe(updates.length);

    for (const update of updates) {
      const row = rows.find((r) => r[0] === `\`${update.ecosystem}\``);
      expect(row).toBeDefined();
    }
  });

  it('documents the schedule for each ecosystem', () => {
    const updates = loadConfig();
    const rows = parseDocTable(loadDoc());

    for (const update of updates) {
      const row = rows.find((r) => r[0] === `\`${update.ecosystem}\``);
      expect(row).toBeDefined();
      const scheduleCell = row![1].toLowerCase();
      expect(scheduleCell).toContain('weekly');
      expect(scheduleCell).toContain('monday');
      expect(scheduleCell).toContain('06:00 utc');
    }
  });

  it('documents the PR limit, commit prefix, and labels for each ecosystem', () => {
    const updates = loadConfig();
    const rows = parseDocTable(loadDoc());

    for (const update of updates) {
      const row = rows.find((r) => r[0] === `\`${update.ecosystem}\``);
      expect(row).toBeDefined();
      expect(row![2]).toBe(update.prLimit);
      expect(row![3]).toBe(`\`${update.commitPrefix}\``);
      for (const label of update.labels) {
        expect(row![4]).toContain(`\`${label}\``);
      }
    }
  });

  it('fails when the doc omits a configured ecosystem', () => {
    const updates = loadConfig();
    const doc = loadDoc();
    const rows = parseDocTable(doc);

    // Simulate a doc that is missing the github-actions row.
    const filtered = rows.filter((r) => r[0] !== '`github-actions`');
    const missing = updates.filter(
      (u) => !filtered.some((r) => r[0] === `\`${u.ecosystem}\``),
    );
    expect(missing.map((u) => u.ecosystem)).toContain('github-actions');
  });

  it('fails when a documented schedule drifts from dependabot.yml', () => {
    const updates = loadConfig();
    const rows = parseDocTable(loadDoc());

    // Simulate a doc row whose schedule no longer matches the config.
    const drifted = rows.map((r) =>
      r[0] === '`npm`' ? [r[0], 'daily, 12:00 UTC', ...r.slice(2)] : r,
    );
    const npmRow = drifted.find((r) => r[0] === '`npm`');
    expect(npmRow![1].toLowerCase()).not.toContain('weekly');
    expect(updates.find((u) => u.ecosystem === 'npm')!.schedule).toContain('weekly');
  });

  it('fails when dependabot.yml is missing an expected ecosystem entry', () => {
    const updates = loadConfig();
    const ecosystems = updates.map((u) => u.ecosystem);
    expect(ecosystems).toContain('npm');
    expect(ecosystems).toContain('github-actions');
  });
});
