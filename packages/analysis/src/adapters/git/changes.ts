import type { RepositoryChange } from '../../ports/repository.js';
export const EXCLUDE = /(?:^|\/)(?:node_modules|dist|build|coverage|vendor|\.git|\.reviewdebt-cache)(?:\/|$)|(?:package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$/;
export function parseChanges(statusText: string, statText: string): RepositoryChange[] {
  const tokens = statusText.split('\0'), records = new Map<string, RepositoryChange>();
  for (let i = 0; i < tokens.length && tokens[i];) {
    const code = tokens[i++]!, old = tokens[i++]!;
    const rename = code.startsWith('R') || code.startsWith('C');
    const path = rename ? tokens[i++]! : old;
    records.set(path, { path, ...(rename ? { previousPath: old } : {}),
      status: code.startsWith('A') ? 'added' : code.startsWith('D') ? 'deleted' : code.startsWith('R') ? 'renamed' : code.startsWith('C') ? 'copied' : 'modified',
      addedLines: 0, deletedLines: 0, isBinary: false, isGenerated: EXCLUDE.test(path) });
  }
  const stats = statText.split('\0');
  for (let i = 0; i < stats.length && stats[i];) {
    const raw = stats[i++]!, first = raw.indexOf('\t'), second = raw.indexOf('\t', first + 1);
    const added = raw.slice(0, first), deleted = raw.slice(first + 1, second);
    let path = raw.slice(second + 1);
    if (!path) { i++; path = stats[i++]!; }
    const entry = records.get(path);
    if (entry) { entry.addedLines = Number(added) || 0; entry.deletedLines = Number(deleted) || 0; entry.isBinary = added === '-' || deleted === '-'; }
  }
  return [...records.values()].sort((a, b) => a.path.localeCompare(b.path));
}
