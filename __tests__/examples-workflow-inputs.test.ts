/**
 * Validates every docs/examples/*.yml workflow step using TrustBridge Action
 * (or its bundled composite actions) against declared action.yml inputs and
 * required input contracts (Issue #1175).
 */
import * as fs from 'fs';
import * as path from 'path';
const yaml = require('js-yaml') as { load: (input: string) => unknown };

const REPO_ROOT = path.resolve(__dirname, '..');
const EXAMPLES_DIR = path.join(REPO_ROOT, 'docs', 'examples');
const ROOT_ACTION_YML = path.join(REPO_ROOT, 'action.yml');

export interface ActionInputSpec {
  declared: Set<string>;
  required: Set<string>;
}

interface WorkflowStep {
  name?: string;
  id?: string;
  uses?: string;
  with?: Record<string, unknown>;
}

interface WorkflowJob {
  steps?: WorkflowStep[];
}

interface WorkflowDocument {
  jobs?: Record<string, WorkflowJob>;
}

export function loadActionInputSpec(actionYmlPath: string): ActionInputSpec {
  const raw = fs.readFileSync(actionYmlPath, 'utf8');
  const lines = raw.split('\n');
  const declared = new Set<string>();
  const required = new Set<string>();

  let inInputsSection = false;
  let currentInput: string | null = null;
  let currentRequired = false;

  const commitCurrent = (): void => {
    if (currentInput !== null) {
      declared.add(currentInput);
      if (currentRequired) {
        required.add(currentInput);
      }
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (/^inputs:\s*$/.test(line)) {
      inInputsSection = true;
      continue;
    }
    if (inInputsSection && /^[a-zA-Z_]/.test(line) && !/^\s/.test(line)) {
      commitCurrent();
      inInputsSection = false;
      currentInput = null;
      continue;
    }
    if (!inInputsSection || /^\s*#/.test(line)) continue;

    const keyMatch = line.match(/^  ([a-zA-Z_][a-zA-Z0-9_-]*):\s*$/);
    if (keyMatch) {
      commitCurrent();
      currentInput = keyMatch[1]!;
      currentRequired = false;
      continue;
    }

    const reqMatch = line.match(/^    required:\s*(true|false)\s*$/);
    if (reqMatch && currentInput !== null) {
      currentRequired = reqMatch[1] === 'true';
    }
  }
  commitCurrent();

  return { declared, required };
}

/**
 * Resolve which action.yml specification governs a workflow step's `uses:` ref.
 * Returns null for third-party actions (e.g. actions/checkout) or reusable workflows.
 */
export function resolveTargetActionYml(usesRef: string, repoRoot: string = REPO_ROOT): string | null {
  const trimmed = usesRef.trim();

  // Local root action reference (`./`)
  if (trimmed === './' || trimmed === '.') {
    return path.join(repoRoot, 'action.yml');
  }

  // Local composite action (`./.github/actions/<name>`)
  const localComposite = trimmed.match(/^\.\/\.github\/actions\/([a-zA-Z0-9_-]+)\/?$/);
  if (localComposite) {
    return path.join(repoRoot, '.github', 'actions', localComposite[1]!, 'action.yml');
  }

  // Remote root action (`Stellar-TrustBridge/trustbridge-action@<ref>` or legacy org alias)
  if (/^(?:Stellar-TrustBridge|trustbridge)\/trustbridge-action(?:@[^\s]+)?$/i.test(trimmed)) {
    return path.join(repoRoot, 'action.yml');
  }

  // Remote composite sub-action (`Stellar-TrustBridge/trustbridge-action/.github/actions/<name>@<ref>`)
  const remoteComposite = trimmed.match(
    /^(?:Stellar-TrustBridge|trustbridge)\/trustbridge-action\/\.github\/actions\/([a-zA-Z0-9_-]+)(?:@[^\s]+)?$/i,
  );
  if (remoteComposite) {
    return path.join(repoRoot, '.github', 'actions', remoteComposite[1]!, 'action.yml');
  }

  return null;
}

export interface WorkflowInputViolation {
  file: string;
  job: string;
  stepLabel: string;
  uses: string;
  unknownInputs: string[];
  missingRequiredInputs: string[];
}

export function validateWorkflowYamlInputs(
  workflowYaml: string,
  fileLabel: string,
  specResolver: (usesRef: string) => ActionInputSpec | null,
): { checkedSteps: number; violations: WorkflowInputViolation[] } {
  const doc = yaml.load(workflowYaml) as WorkflowDocument | null;
  const jobs = doc?.jobs ?? {};
  let checkedSteps = 0;
  const violations: WorkflowInputViolation[] = [];

  for (const [jobId, job] of Object.entries(jobs)) {
    const steps = Array.isArray(job?.steps) ? job.steps : [];
    steps.forEach((step, idx) => {
      if (!step || typeof step.uses !== 'string') return;
      const spec = specResolver(step.uses);
      if (!spec) return;

      checkedSteps += 1;
      const withMap = step.with && typeof step.with === 'object' ? step.with : {};
      const providedKeys = Object.keys(withMap);

      const unknownInputs = providedKeys.filter((k) => !spec.declared.has(k));
      const missingRequiredInputs = [...spec.required].filter((reqKey) => {
        if (!Object.prototype.hasOwnProperty.call(withMap, reqKey)) return true;
        const val = withMap[reqKey];
        return val === undefined || val === null || String(val).trim() === '';
      });

      if (unknownInputs.length > 0 || missingRequiredInputs.length > 0) {
        violations.push({
          file: fileLabel,
          job: jobId,
          stepLabel: step.name ?? step.id ?? `step[${idx}]`,
          uses: step.uses,
          unknownInputs,
          missingRequiredInputs,
        });
      }
    });
  }

  return { checkedSteps, violations };
}

describe('docs/examples workflow with: inputs contract (#1175)', () => {
  const specCache = new Map<string, ActionInputSpec>();
  const repoSpecResolver = (usesRef: string): ActionInputSpec | null => {
    const targetPath = resolveTargetActionYml(usesRef, REPO_ROOT);
    if (!targetPath) return null;
    if (!specCache.has(targetPath)) {
      specCache.set(targetPath, loadActionInputSpec(targetPath));
    }
    return specCache.get(targetPath)!;
  };

  const exampleFiles = fs
    .readdirSync(EXAMPLES_DIR)
    .filter((f) => f.endsWith('.yml') || f.endsWith('.yaml'))
    .sort();

  it('discovers docs/examples workflow files and declared required inputs in action.yml', () => {
    expect(exampleFiles.length).toBeGreaterThanOrEqual(18);
    const rootSpec = loadActionInputSpec(ROOT_ACTION_YML);
    expect(rootSpec.declared.size).toBeGreaterThan(50);
    expect(rootSpec.required.has('github_token')).toBe(true);
  });

  it('validates every docs/examples/*.yml step using TrustBridge Action against action.yml', () => {
    let totalCheckedSteps = 0;
    const allViolations: WorkflowInputViolation[] = [];

    for (const file of exampleFiles) {
      const content = fs.readFileSync(path.join(EXAMPLES_DIR, file), 'utf8');
      const { checkedSteps, violations } = validateWorkflowYamlInputs(content, file, repoSpecResolver);
      totalCheckedSteps += checkedSteps;
      allViolations.push(...violations);
    }

    expect(totalCheckedSteps).toBeGreaterThanOrEqual(14);
    expect(allViolations).toEqual([]);
  });

  it('fails when an example workflow passes an undeclared or renamed with: key', () => {
    const badYaml = [
      'name: Broken Example',
      'on: [issues]',
      'jobs:',
      '  check:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: Run TrustBridge',
      '        uses: Stellar-TrustBridge/trustbridge-action@v1',
      '        with:',
      '          github_token: ${{ secrets.GITHUB_TOKEN }}',
      '          renamed_nonexistent_input: "foo"',
    ].join('\n');

    const { checkedSteps, violations } = validateWorkflowYamlInputs(badYaml, 'broken.yml', repoSpecResolver);
    expect(checkedSteps).toBe(1);
    expect(violations).toEqual([
      expect.objectContaining({
        file: 'broken.yml',
        job: 'check',
        unknownInputs: ['renamed_nonexistent_input'],
        missingRequiredInputs: [],
      }),
    ]);
  });

  it('fails when an example workflow omits a required input or omits with: altogether', () => {
    const missingReqYaml = [
      'name: Missing Required Input',
      'on: [issues]',
      'jobs:',
      '  validate:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - id: missing-token',
      '        uses: ./',
      '        with:',
      '          stellar_address_input: GABC',
      '      - id: no-with-block',
      '        uses: Stellar-TrustBridge/trustbridge-action/.github/actions/trustbridge-label-gate@v1',
    ].join('\n');

    const { checkedSteps, violations } = validateWorkflowYamlInputs(
      missingReqYaml,
      'missing-required.yml',
      repoSpecResolver,
    );
    expect(checkedSteps).toBe(2);
    expect(violations).toHaveLength(2);
    expect(violations[0]?.missingRequiredInputs).toContain('github_token');
    expect(violations[1]?.missingRequiredInputs).toContain('github_token');
  });
});
