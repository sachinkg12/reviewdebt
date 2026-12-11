import type { ChangedFile, FileDiff, PullRequestContext } from '../types/context.js';

export function globToRegex(pattern: string): RegExp {
  let s = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  s = s.replace(/\*\*\//g, '__GLOBSTAR_LEAD__');
  s = s.replace(/\/\*\*/g, '__GLOBSTAR_TRAIL__');
  s = s.replace(/\*\*/g, '__GLOBSTAR__');
  s = s.replace(/\*/g, '[^/]*');
  s = s.replace(/__GLOBSTAR_LEAD__/g, '(?:.*\\/)?');
  s = s.replace(/__GLOBSTAR_TRAIL__/g, '(?:\\/.*)?');
  s = s.replace(/__GLOBSTAR__/g, '.*');
  return new RegExp(`^${s}$`);
}

export function normalizeIgnoredPaths(
  ctx: Omit<PullRequestContext, 'ignoredPathCount'>,
  ignorePaths: readonly string[],
): PullRequestContext {
  if (ignorePaths.length === 0) {
    return { ...ctx, ignoredPathCount: 0 };
  }
  const patterns = ignorePaths.map(globToRegex);
  const ignored = new Set<string>();
  const keptFiles: ChangedFile[] = [];
  for (const f of ctx.changedFiles) {
    if (patterns.some((p) => p.test(f.path))) {
      ignored.add(f.path);
    } else {
      keptFiles.push(f);
    }
  }
  const keptDiffs: FileDiff[] = ctx.fileDiffs.filter((d) => !ignored.has(d.path));
  return {
    ...ctx,
    changedFiles: keptFiles,
    fileDiffs: keptDiffs,
    ignoredPathCount: ignored.size,
  };
}
