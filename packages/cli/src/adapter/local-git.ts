import { simpleGit, type SimpleGit } from 'simple-git';
import type {
  ChangedFile,
  CommitMeta,
  FileDiff,
  FileStatus,
  LinkedIssue,
  PullRequestContext,
  RepoMeta,
} from '@reviewdebt/core';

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
  const out: LinkedIssue[] = [];
  if (!text) return out;
  let m: RegExpExecArray | null;
  // Clone the regex so we don't share lastIndex across calls.
  const re = new RegExp(LINKED_ISSUE_RE.source, LINKED_ISSUE_RE.flags);
  while ((m = re.exec(text)) !== null) {
    const raw = m[0];
    const numStr = m[1] ?? m[2];
    if (!numStr) continue;
    const n = Number(numStr);
    if (Number.isFinite(n)) out.push({ number: n, raw, source });
  }
  return out;
}

function statusFromCode(code: string): { status: FileStatus; isRenameOrCopy: boolean } {
  if (code === 'A') return { status: 'added', isRenameOrCopy: false };
  if (code === 'D') return { status: 'deleted', isRenameOrCopy: false };
  if (code === 'M' || code === 'T') return { status: 'modified', isRenameOrCopy: false };
  if (code.startsWith('R')) return { status: 'renamed', isRenameOrCopy: true };
  if (code.startsWith('C')) return { status: 'copied', isRenameOrCopy: true };
  return { status: 'modified', isRenameOrCopy: false };
}

/**
 * Resolve a `--numstat` path string to the NEW path after rename arrows are
 * applied. Handles the three shapes git can emit:
 *   - `path/to/file.ts` — no arrow
 *   - `dir/{old => new}/file.ts` — brace-collapse rename (new may be empty)
 *   - `oldpath => newpath` — plain rename (older git versions)
 */
export function resolveNumstatPath(raw: string): string {
  let path = raw.trim();
  const arrow = path.match(/\{(.*?) => (.*?)\}/);
  if (arrow) {
    path = path.replace(arrow[0], arrow[2]!);
    // Normalize `//` that can appear when the new portion is empty, e.g.
    // `src/{utils/helpers => }/foo.ts` collapses to `src//foo.ts`.
    path = path.replace(/\/{2,}/g, '/');
  } else if (path.includes(' => ') && !path.includes('{')) {
    const idx = path.indexOf(' => ');
    path = path.slice(idx + 4);
  }
  return path;
}

export interface BuildLocalContextArgs {
  cwd: string;
  baseRef: string;
  headRef: string;
  prTitle?: string;
  prBody?: string;
  prBranchName?: string;
}

export async function buildLocalContext(
  args: BuildLocalContextArgs,
): Promise<Omit<PullRequestContext, 'ignoredPathCount'>> {
  const git: SimpleGit = simpleGit({ baseDir: args.cwd });

  // Validate that the refs resolve. If either fails, simpleGit throws — let it bubble.
  await git.revparse([args.baseRef]);
  await git.revparse([args.headRef]);

  const range = `${args.baseRef}..${args.headRef}`;

  // 1. --name-status with rename detection.
  const nameStatusRaw = await git.raw(['diff', '--name-status', '-M', '-C', range]);
  const statusByPath = new Map<string, { status: FileStatus; previousPath?: string }>();
  for (const line of nameStatusRaw.split('\n')) {
    if (!line.trim()) continue;
    const parts = line.split('\t');
    const code = parts[0]!;
    const { status, isRenameOrCopy } = statusFromCode(code);
    if (isRenameOrCopy) {
      const previousPath = parts[1];
      const currentPath = parts[2];
      if (previousPath && currentPath) {
        statusByPath.set(currentPath, { status, previousPath });
      }
    } else {
      const path = parts[1];
      if (path) statusByPath.set(path, { status });
    }
  }

  // 2. --numstat for line counts.
  const numstatRaw = await git.raw(['diff', '--numstat', '-M', '-C', range]);
  const changedFiles: ChangedFile[] = [];
  for (const line of numstatRaw.split('\n')) {
    if (!line.trim()) continue;
    const parts = line.split('\t');
    const addedStr = parts[0];
    const deletedStr = parts[1];
    // For renames/copies, numstat reports `<added>\t<deleted>\t<oldpath> => <newpath>` OR
    // sometimes splits across two more columns. simpleGit's raw passes it through verbatim.
    // The third+ columns combined are the path; for plain renames it's `oldpath\tnewpath`
    // with `-z` only. Without `-z`, the path is in part 2 and may contain `{old => new}`.
    // For our purposes we want the NEW path. Use the path from statusByPath as authoritative
    // when there's exactly one matching entry; otherwise fall back to the raw column.
    const path = resolveNumstatPath(parts.slice(2).join('\t'));
    if (!path) continue;

    const isBinary = addedStr === '-' && deletedStr === '-';
    const s = statusByPath.get(path) ?? { status: 'modified' as FileStatus };
    const entry: ChangedFile = {
      path,
      status: s.status,
      addedLines: isBinary ? 0 : Number(addedStr) || 0,
      deletedLines: isBinary ? 0 : Number(deletedStr) || 0,
      isBinary,
      isGenerated: isGeneratedPath(path),
    };
    if (s.previousPath) entry.previousPath = s.previousPath;
    changedFiles.push(entry);
  }
  changedFiles.sort((a, b) => a.path.localeCompare(b.path));

  // 3. Per-file patches.
  const fileDiffs: FileDiff[] = [];
  for (const f of changedFiles) {
    if (f.isBinary) {
      fileDiffs.push({ path: f.path, patch: '', isBinary: true });
      continue;
    }
    const patch = await git.raw(['diff', '--unified=3', range, '--', f.path]);
    fileDiffs.push({ path: f.path, patch, isBinary: false });
  }

  // 4. Commit log between base..head.
  const logRaw = await git.raw([
    'log',
    range,
    '--format=%H%x09%an%x09%ae%x09%B%x1e',
  ]);
  const commits: CommitMeta[] = [];
  for (const block of logRaw.split('\x1e')) {
    const t = block.trim();
    if (!t) continue;
    const cols = t.split('\t');
    if (cols.length < 4) continue;
    const sha = cols[0]!;
    const authorName = cols[1] ?? '';
    const authorEmail = cols[2] ?? '';
    // The message may itself contain tabs; rejoin from column 3 onward.
    const message = cols.slice(3).join('\t');
    const coAuthors: string[] = [];
    const coRe = /co-authored-by:\s*([^<\n]+)/gi;
    let m: RegExpExecArray | null;
    while ((m = coRe.exec(message)) !== null) {
      const name = (m[1] ?? '').trim();
      if (name) coAuthors.push(name);
    }
    commits.push({ sha, authorName, authorEmail, message, coAuthors });
  }

  // 5. Linked issues from PR body + commit messages.
  const linkedIssues: LinkedIssue[] = [
    ...parseLinkedIssues(args.prBody ?? '', 'pr-body'),
    ...parseLinkedIssues(commits.map((c) => c.message).join('\n'), 'commit-message'),
  ];

  const repositoryMetadata: RepoMeta = {};

  return {
    baseRef: args.baseRef,
    headRef: args.headRef,
    changedFiles,
    fileDiffs,
    commits,
    prTitle: args.prTitle ?? '',
    prBody: args.prBody ?? '',
    prLabels: [],
    prBranchName: args.prBranchName ?? '',
    linkedIssues,
    ciChecks: [],
    ciOverallStatus: 'unavailable',
    repositoryMetadata,
  };
}
