import type { Octokit } from '@octokit/rest';
import type {
  ChangedFile,
  CiCheck,
  CiStatus,
  CommitMeta,
  ConfigWarning,
  FileDiff,
  FileStatus,
  LinkedIssue,
  PullRequestContext,
  RepoMeta,
} from '@reviewdebt/core';
import { guard } from './permission-guard.js';

const GENERATED_HINTS = [
  /(^|\/)dist\//i,
  /(^|\/)build\//i,
  /(^|\/)coverage\//i,
  /\.min\.\w+$/i,
  /\.bundle\.\w+$/i,
  /\.generated\.\w+$/i,
  /\.gen\.\w+$/i,
  /(^|\/)package-lock\.json$/i,
  /(^|\/)yarn\.lock$/i,
  /(^|\/)pnpm-lock\.yaml$/i,
];
function isGeneratedPath(path: string): boolean {
  return GENERATED_HINTS.some((re) => re.test(path));
}

const LINKED_ISSUE_RE =
  /(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?|ref(?:erence)?s?|see)\s+#(\d+)|(?<!\w)#(\d+)/gi;

function parseLinkedIssues(text: string, source: LinkedIssue['source']): LinkedIssue[] {
  if (!text) return [];
  const out: LinkedIssue[] = [];
  const re = new RegExp(LINKED_ISSUE_RE.source, LINKED_ISSUE_RE.flags);
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const numStr = m[1] ?? m[2];
    if (!numStr) continue;
    const n = Number(numStr);
    if (Number.isFinite(n)) out.push({ number: n, raw: m[0], source });
  }
  return out;
}

function statusFromOctokit(s: string): FileStatus {
  if (s === 'added') return 'added';
  if (s === 'removed') return 'deleted';
  if (s === 'renamed') return 'renamed';
  if (s === 'copied') return 'copied';
  return 'modified';
}

interface RawCheckRun {
  name: string;
  status: string;
  conclusion: string | null;
  html_url?: string;
}

function classifyCi(checks: RawCheckRun[]): CiStatus {
  if (checks.length === 0) return 'missing';
  // A known failure dominates, even if other checks are still running — a red
  // check plus a pending check is 'failed', not 'pending'.
  if (
    checks.some(
      (c) => c.conclusion === 'failure' || c.conclusion === 'cancelled' || c.conclusion === 'timed_out',
    )
  ) {
    return 'failed';
  }
  if (checks.some((c) => c.status !== 'completed')) return 'pending';
  if (
    checks.every(
      (c) => c.conclusion === 'success' || c.conclusion === 'skipped' || c.conclusion === 'neutral',
    )
  ) {
    return 'passed';
  }
  return 'pending';
}

export interface BuildContextArgs {
  octokit: Octokit;
  owner: string;
  repo: string;
  prNumber: number;
  baseRef: string;
  headRef: string;
}

export interface BuildContextResult {
  context: Omit<PullRequestContext, 'ignoredPathCount'>;
  warnings: ConfigWarning[];
}

interface RawPullData {
  title: string;
  body: string;
  labels: string[];
  branchName: string;
  headSha: string;
}

interface RawListedFile {
  filename: string;
  previous_filename?: string;
  status: string;
  additions: number;
  deletions: number;
  patch?: string;
}

interface RawCommit {
  sha: string;
  commit: {
    message: string;
    author: { name?: string; email?: string } | null;
  };
}

export async function buildOctokitContext(args: BuildContextArgs): Promise<BuildContextResult> {
  const warnings: ConfigWarning[] = [];

  // 1. pulls.get
  const pullGuard = await guard('pulls.get', () =>
    args.octokit.pulls.get({ owner: args.owner, repo: args.repo, pull_number: args.prNumber }),
  );
  let pull: RawPullData = { title: '', body: '', labels: [], branchName: args.headRef, headSha: '' };
  if (pullGuard.ok && pullGuard.value) {
    const d = (pullGuard.value as { data: Record<string, unknown> }).data;
    pull = {
      title: (d['title'] as string) ?? '',
      body: (d['body'] as string | null) ?? '',
      labels: ((d['labels'] as Array<string | { name?: string }>) ?? [])
        .map((l) => (typeof l === 'string' ? l : l.name ?? ''))
        .filter((s) => s.length > 0),
      branchName: ((d['head'] as { ref?: string } | undefined)?.ref) ?? args.headRef,
      headSha: ((d['head'] as { sha?: string } | undefined)?.sha) ?? '',
    };
  } else {
    warnings.push({
      kind: 'unknown-key',
      message: `pulls.get failed (${pullGuard.ok ? 0 : pullGuard.status}): falling back to event payload data.`,
    });
  }

  // 2. pulls.listFiles (paginated)
  const filesGuard = await guard('pulls.listFiles', () =>
    args.octokit.paginate(args.octokit.pulls.listFiles, {
      owner: args.owner,
      repo: args.repo,
      pull_number: args.prNumber,
      per_page: 100,
    }),
  );
  const changedFiles: ChangedFile[] = [];
  const fileDiffs: FileDiff[] = [];
  if (filesGuard.ok && filesGuard.value) {
    const raw = filesGuard.value as RawListedFile[];
    for (const f of raw) {
      const isBinary = f.patch === undefined;
      const entry: ChangedFile = {
        path: f.filename,
        status: statusFromOctokit(f.status),
        addedLines: isBinary ? 0 : f.additions,
        deletedLines: isBinary ? 0 : f.deletions,
        isBinary,
        isGenerated: isGeneratedPath(f.filename),
      };
      if (f.previous_filename) entry.previousPath = f.previous_filename;
      changedFiles.push(entry);
      fileDiffs.push({ path: f.filename, patch: f.patch ?? '', isBinary });
    }
  } else {
    warnings.push({
      kind: 'unknown-key',
      message: `pulls.listFiles failed (${filesGuard.ok ? 0 : filesGuard.status}).`,
    });
  }
  changedFiles.sort((a, b) => a.path.localeCompare(b.path));
  fileDiffs.sort((a, b) => a.path.localeCompare(b.path));

  // 3. pulls.listCommits (paginated)
  const commitsGuard = await guard('pulls.listCommits', () =>
    args.octokit.paginate(args.octokit.pulls.listCommits, {
      owner: args.owner,
      repo: args.repo,
      pull_number: args.prNumber,
      per_page: 100,
    }),
  );
  const commits: CommitMeta[] = [];
  if (commitsGuard.ok && commitsGuard.value) {
    const raw = commitsGuard.value as RawCommit[];
    for (const c of raw) {
      const msg = c.commit.message ?? '';
      const coAuthors: string[] = [];
      const coRe = /co-authored-by:\s*([^<\n]+)/gi;
      let m: RegExpExecArray | null;
      while ((m = coRe.exec(msg)) !== null) {
        const name = (m[1] ?? '').trim();
        if (name) coAuthors.push(name);
      }
      commits.push({
        sha: c.sha,
        authorName: c.commit.author?.name ?? '',
        authorEmail: c.commit.author?.email ?? '',
        message: msg,
        coAuthors,
      });
    }
  }

  // 4. checks.listForRef (if we know the head SHA)
  let ciOverallStatus: CiStatus = 'unavailable';
  const ciChecks: CiCheck[] = [];
  if (pull.headSha) {
    const checksGuard = await guard('checks.listForRef', () =>
      args.octokit.paginate(args.octokit.checks.listForRef, {
        owner: args.owner,
        repo: args.repo,
        ref: pull.headSha,
        per_page: 100,
      }),
    );
    if (checksGuard.ok && checksGuard.value) {
      const raw = checksGuard.value as RawCheckRun[];
      ciOverallStatus = classifyCi(raw);
      for (const c of raw) {
        const entry: CiCheck = { name: c.name, status: classifyCi([c]), conclusion: c.conclusion };
        if (c.html_url) entry.url = c.html_url;
        ciChecks.push(entry);
      }
    } else {
      ciOverallStatus = 'unavailable';
    }
  }

  // 5. Linked issues
  const linkedIssues: LinkedIssue[] = [
    ...parseLinkedIssues(pull.body, 'pr-body'),
    ...parseLinkedIssues(commits.map((c) => c.message).join('\n'), 'commit-message'),
  ];

  // 6. Repo metadata (owner/repo known, default branch unknown without an extra API call — skip)
  const repositoryMetadata: RepoMeta = {
    ownerLogin: args.owner,
    repoName: args.repo,
  };

  return {
    context: {
      baseRef: args.baseRef,
      headRef: args.headRef,
      changedFiles,
      fileDiffs,
      commits,
      prTitle: pull.title,
      prBody: pull.body,
      prLabels: pull.labels,
      prBranchName: pull.branchName,
      linkedIssues,
      ciChecks,
      ciOverallStatus,
      repositoryMetadata,
    },
    warnings,
  };
}
