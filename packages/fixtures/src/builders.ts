import type {
  ChangedFile,
  CommitMeta,
  FileDiff,
  PullRequestContext,
} from '@reviewdebt/core';

export function changedFile(path: string, opts: Partial<ChangedFile> = {}): ChangedFile {
  return {
    path,
    status: opts.status ?? 'modified',
    addedLines: opts.addedLines ?? 1,
    deletedLines: opts.deletedLines ?? 0,
    isBinary: opts.isBinary ?? false,
    isGenerated: opts.isGenerated ?? false,
    ...(opts.previousPath ? { previousPath: opts.previousPath } : {}),
  };
}

export function commit(
  sha: string,
  message: string,
  coAuthors: string[] = [],
  authorName = 'Dev',
  authorEmail = 'dev@example.com',
): CommitMeta {
  return { sha, authorName, authorEmail, message, coAuthors };
}

export function emptyDiff(path: string, isBinary = false): FileDiff {
  return { path, patch: '', isBinary };
}

export function emptyContext(overrides: Partial<PullRequestContext> = {}): PullRequestContext {
  return {
    baseRef: 'main',
    headRef: 'HEAD',
    changedFiles: [],
    fileDiffs: [],
    commits: [],
    prTitle: '',
    prBody: '',
    prLabels: [],
    prBranchName: '',
    linkedIssues: [],
    ciChecks: [],
    ciOverallStatus: 'unavailable',
    repositoryMetadata: {},
    ignoredPathCount: 0,
    ...overrides,
  };
}
