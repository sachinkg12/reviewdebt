export type FileStatus = 'added' | 'modified' | 'deleted' | 'renamed' | 'copied';

export interface ChangedFile {
  path: string;
  previousPath?: string;
  status: FileStatus;
  addedLines: number;
  deletedLines: number;
  isBinary: boolean;
  isGenerated: boolean;
}

export interface FileDiff {
  path: string;
  patch: string;
  isBinary: boolean;
}

export interface CommitMeta {
  sha: string;
  authorName: string;
  authorEmail: string;
  message: string;
  coAuthors: string[];
}

export interface LinkedIssue {
  number: number;
  raw: string;
  source: 'pr-body' | 'commit-message';
}

export type CiStatus = 'passed' | 'failed' | 'pending' | 'missing' | 'unavailable';

export interface CiCheck {
  name: string;
  status: CiStatus;
  conclusion: string | null;
  url?: string;
}

export interface RepoMeta {
  ownerLogin?: string;
  repoName?: string;
  defaultBranch?: string;
}

export interface PullRequestContext {
  baseRef: string;
  headRef: string;
  changedFiles: ChangedFile[];
  fileDiffs: FileDiff[];
  commits: CommitMeta[];
  prTitle: string;
  prBody: string;
  prLabels: string[];
  prBranchName: string;
  linkedIssues: LinkedIssue[];
  ciChecks: CiCheck[];
  ciOverallStatus: CiStatus;
  repositoryMetadata: RepoMeta;
  ignoredPathCount: number;
}
