import { updateProjectV2Status, matchesRepoAllowlist } from '../src/projects';
import * as core from '@actions/core';
import { logger } from '../src/logger';

jest.mock('@actions/core');
jest.mock('../src/logger');

describe('updateProjectV2Status', () => {
  const mockGraphql = jest.fn();
  const mockOctokit = { graphql: mockGraphql };

  beforeEach(() => {
    mockGraphql.mockReset();
    jest.clearAllMocks();
  });

  it('updates project status (happy path, single-select)', async () => {
    mockGraphql.mockResolvedValueOnce({
      node: {
        fields: {
          nodes: [
            {
              id: 'field-1',
              name: 'Status',
              options: [
                { id: 'opt-1', name: 'Done' }
              ]
            }
          ]
        }
      }
    });

    mockGraphql.mockResolvedValueOnce({
      addProjectV2ItemById: {
        item: { id: 'item-1' }
      }
    });

    mockGraphql.mockResolvedValueOnce({});

    const result = await updateProjectV2Status({
      octokit: mockOctokit as any,
      projectId: 'proj-1',
      contentNodeId: 'content-1',
      targetStatusValue: 'Done'
    });

    expect(result).toEqual({ updated: true, itemId: 'item-1' });
    expect(mockGraphql).toHaveBeenCalledTimes(3);
  });

  it('updates project status (happy path, text field)', async () => {
    mockGraphql.mockResolvedValueOnce({
      node: {
        fields: {
          nodes: [
            {
              id: 'field-1',
              name: 'Status'
            }
          ]
        }
      }
    });

    mockGraphql.mockResolvedValueOnce({
      addProjectV2ItemById: {
        item: { id: 'item-1' }
      }
    });

    mockGraphql.mockResolvedValueOnce({});

    const result = await updateProjectV2Status({
      octokit: mockOctokit as any,
      projectId: 'proj-1',
      contentNodeId: 'content-1',
      targetStatusValue: 'Done'
    });

    expect(result).toEqual({ updated: true, itemId: 'item-1' });
  });

  it('handles missing project or missing fields', async () => {
    mockGraphql.mockResolvedValueOnce({ node: null });

    const result = await updateProjectV2Status({
      octokit: mockOctokit as any,
      projectId: 'proj-1',
      contentNodeId: 'content-1',
      targetStatusValue: 'Done'
    });

    expect(result.updated).toBe(false);
    expect(result.error).toMatch(/not found or lacks readable fields/);
    expect(core.warning).toHaveBeenCalled();
  });

  it('handles missing status option', async () => {
    mockGraphql.mockResolvedValueOnce({
      node: {
        fields: {
          nodes: [
            {
              id: 'field-1',
              name: 'Status',
              options: [
                { id: 'opt-1', name: 'In Progress' }
              ]
            }
          ]
        }
      }
    });

    mockGraphql.mockResolvedValueOnce({
      addProjectV2ItemById: {
        item: { id: 'item-1' }
      }
    });

    mockGraphql.mockResolvedValueOnce({});

    const result = await updateProjectV2Status({
      octokit: mockOctokit as any,
      projectId: 'proj-1',
      contentNodeId: 'content-1',
      targetStatusValue: 'Done'
    });

    expect(result.updated).toBe(false);
    expect(result.error).toMatch(/Option "Done" not found/);
    expect(core.warning).toHaveBeenCalled();
  });

  it('soft-fails on GraphQL errors (does not throw)', async () => {
    mockGraphql.mockRejectedValueOnce(new Error('Resource not accessible by integration'));

    const result = await updateProjectV2Status({
      octokit: mockOctokit as any,
      projectId: 'proj-1',
      contentNodeId: 'content-1',
      targetStatusValue: 'Done'
    });

    expect(result.updated).toBe(false);
    expect(result.error).toMatch(/Resource not accessible/);
    expect(core.warning).toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalled();
  });

  // Issue #695 — GraphQL failure mode tests

  it('skips GraphQL call entirely when projectId is empty', async () => {
    const result = await updateProjectV2Status({
      octokit: mockOctokit as any,
      projectId: '',
      contentNodeId: 'content-1',
      targetStatusValue: 'Done',
    });

    expect(result.updated).toBe(false);
    expect(mockGraphql).not.toHaveBeenCalled();
  });

  it('skips GraphQL call when projectId is whitespace only', async () => {
    const result = await updateProjectV2Status({
      octokit: mockOctokit as any,
      projectId: '   ',
      contentNodeId: 'content-1',
      targetStatusValue: 'Done',
    });

    expect(result.updated).toBe(false);
    expect(mockGraphql).not.toHaveBeenCalled();
  });

  it('skips GraphQL call when targetStatusValue is empty', async () => {
    const result = await updateProjectV2Status({
      octokit: mockOctokit as any,
      projectId: 'proj-1',
      contentNodeId: 'content-1',
      targetStatusValue: '',
    });

    expect(result.updated).toBe(false);
    expect(mockGraphql).not.toHaveBeenCalled();
  });

  it('issues a warning (not setFailed) for permission denied GraphQL errors', async () => {
    // Simulates a token that lacks the "project" OAuth scope.
    const permissionError = Object.assign(new Error('Permission denied: token missing "project" scope'), {
      status: 403,
    });
    mockGraphql.mockRejectedValueOnce(permissionError);

    const result = await updateProjectV2Status({
      octokit: mockOctokit as any,
      projectId: 'proj-1',
      contentNodeId: 'content-1',
      targetStatusValue: 'Done',
    });

    expect(result.updated).toBe(false);
    expect(result.error).toBeDefined();
    expect(core.warning).toHaveBeenCalled();
    // Must never call setFailed — project update is non-fatal.
    expect(core.setFailed).not.toHaveBeenCalled();
  });

  it('issues a warning (not setFailed) for network/timeout GraphQL errors', async () => {
    const networkError = Object.assign(new Error('ECONNRESET: connection reset by peer'), {
      code: 'ECONNRESET',
    });
    mockGraphql.mockRejectedValueOnce(networkError);

    const result = await updateProjectV2Status({
      octokit: mockOctokit as any,
      projectId: 'proj-1',
      contentNodeId: 'content-1',
      targetStatusValue: 'Done',
    });

    expect(result.updated).toBe(false);
    expect(result.error).toBeDefined();
    expect(core.warning).toHaveBeenCalled();
    expect(core.setFailed).not.toHaveBeenCalled();
  });

  it('handles a classic projects v1 node id gracefully (not found, non-fatal)', async () => {
    // A v1 project id passed as a v2 node id causes the node query to return
    // null — the action must warn and return updated: false without throwing.
    mockGraphql.mockResolvedValueOnce({ node: null });

    const result = await updateProjectV2Status({
      octokit: mockOctokit as any,
      projectId: 'MDc6UHJvamVjdDE=',  // classic base64 node id
      contentNodeId: 'content-1',
      targetStatusValue: 'Done',
    });

    expect(result.updated).toBe(false);
    expect(result.error).toMatch(/not found or lacks readable fields/);
    expect(core.warning).toHaveBeenCalled();
    expect(core.setFailed).not.toHaveBeenCalled();
  });

  it('handles token missing project scope on fork workflows gracefully', async () => {
    // On fork PRs the GITHUB_TOKEN never has project scope; this must soft-fail.
    const scopeError = new Error('Although you appear to have the correct authorization, the `Stellar-TrustBridge` organization has enabled OAuth App access restrictions, meaning that data access to third-parties is limited.');
    mockGraphql.mockRejectedValueOnce(scopeError);

    const result = await updateProjectV2Status({
      octokit: mockOctokit as any,
      projectId: 'proj-fork',
      contentNodeId: 'content-fork',
      targetStatusValue: 'In Progress',
    });

    expect(result.updated).toBe(false);
    expect(core.warning).toHaveBeenCalled();
    expect(core.setFailed).not.toHaveBeenCalled();
  });

  it('warns when contentNodeId is missing but projectId is set', async () => {
    const result = await updateProjectV2Status({
      octokit: mockOctokit as any,
      projectId: 'proj-1',
      contentNodeId: '',
      targetStatusValue: 'Done',
    });

    expect(result.updated).toBe(false);
    expect(mockGraphql).not.toHaveBeenCalled();
    expect(core.warning).toHaveBeenCalled();
  });

  it('warns when contentNodeId is whitespace only', async () => {
    const result = await updateProjectV2Status({
      octokit: mockOctokit as any,
      projectId: 'proj-1',
      contentNodeId: '   ',
      targetStatusValue: 'Done',
    });

    expect(result.updated).toBe(false);
    expect(mockGraphql).not.toHaveBeenCalled();
    expect(core.warning).toHaveBeenCalled();
  });

  it('warns when targetStatusValue is whitespace only', async () => {
    const result = await updateProjectV2Status({
      octokit: mockOctokit as any,
      projectId: 'proj-1',
      contentNodeId: 'content-1',
      targetStatusValue: '   ',
    });

    expect(result.updated).toBe(false);
    expect(mockGraphql).not.toHaveBeenCalled();
    expect(core.warning).toHaveBeenCalled();
  });

  it('soft-fails when addProjectV2ItemById returns no item id', async () => {
    mockGraphql.mockResolvedValueOnce({
      node: {
        fields: {
          nodes: [
            {
              id: 'field-1',
              name: 'Status',
              options: [{ id: 'opt-1', name: 'Done' }],
            },
          ],
        },
      },
    });
    mockGraphql.mockResolvedValueOnce({ addProjectV2ItemById: { item: null } });

    const result = await updateProjectV2Status({
      octokit: mockOctokit as any,
      projectId: 'proj-1',
      contentNodeId: 'content-1',
      targetStatusValue: 'Done',
    });

    expect(result.updated).toBe(false);
    expect(core.warning).toHaveBeenCalled();
    expect(core.setFailed).not.toHaveBeenCalled();
  });

  it('soft-fails when the status field update mutation rejects', async () => {
    mockGraphql.mockResolvedValueOnce({
      node: {
        fields: {
          nodes: [
            {
              id: 'field-1',
              name: 'Status',
              options: [{ id: 'opt-1', name: 'Done' }],
            },
          ],
        },
      },
    });
    mockGraphql.mockResolvedValueOnce({ addProjectV2ItemById: { item: { id: 'item-1' } } });
    mockGraphql.mockRejectedValueOnce(new Error('updateProjectV2ItemFieldValue failed'));

    const result = await updateProjectV2Status({
      octokit: mockOctokit as any,
      projectId: 'proj-1',
      contentNodeId: 'content-1',
      targetStatusValue: 'Done',
    });

    expect(result.updated).toBe(false);
    expect(result.error).toMatch(/updateProjectV2ItemFieldValue failed/);
    expect(core.warning).toHaveBeenCalled();
    expect(core.setFailed).not.toHaveBeenCalled();
  });
});

describe('matchesRepoAllowlist', () => {
  it('matches an exact repo name', () => {
    expect(matchesRepoAllowlist('owner/repo', ['owner/repo'])).toBe(true);
  });

  it('matches a wildcard pattern', () => {
    expect(matchesRepoAllowlist('owner/repo', ['owner/*'])).toBe(true);
  });

  it('returns false when the repo is not in the allowlist', () => {
    expect(matchesRepoAllowlist('owner/repo', ['other/repo'])).toBe(false);
  });

  it('returns false for an empty allowlist', () => {
    expect(matchesRepoAllowlist('owner/repo', [])).toBe(false);
  });
});
