/** CODEOWNERS declarations from a pinned base revision; not membership/approval evidence. */
export interface OwnershipPolicy { path: string; ref: string; rules: { pattern: string; owners: string[]; line: number }[]; limitations: string[] }
export interface ReviewOwnership { policy?: { path: string; ref: string }; files: { path: string; owners: string[]; line?: number; status: 'declared' | 'unassigned' | 'partial' | 'unknown' }[]; limitations: string[] }
export function parseOwnership(text: string, path: string, ref: string): OwnershipPolicy {
  const rules: OwnershipPolicy['rules'] = [], limitations: string[] = [];
  if (Buffer.byteLength(text) > 1000000) return { path, ref, rules, limitations: ['The ownership declaration exceeds the supported 1 MB limit. Owners are unknown.'] };
  const lines = text.split(/\r?\n/); if (lines.length > 5000) limitations.push('Only the first 5,000 ownership lines are supported; assignments are partial.');
  for (const [index, raw] of lines.slice(0, 5000).entries()) {
    const line = raw.trim(); if (!line || line.startsWith('#')) continue;
    const parts = line.split(/\s+/), pattern = parts.shift()!, comment = parts.findIndex((p) => p.startsWith('#')), owners = comment < 0 ? parts : parts.slice(0, comment);
    if (pattern.length > 300 || /[!\[\]\\\x00-\x1f]/.test(pattern) || owners.some((o) => !/^(?:@[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_.-]+)?|[^\s@]+@[^\s@]+\.[^\s@]+)$/.test(o))) { if (limitations.length < 30) limitations.push(`${path}:${index + 1}: unsupported ownership syntax; effective assignments may differ.`); continue; }
    rules.push({ pattern, owners, line: index + 1 });
  }
  return { path, ref, rules, limitations };
}
function segmentMatches(pattern: string, value: string): boolean {
  let p = 0, s = 0, star = -1, mark = 0;
  while (s < value.length) {
    if (pattern[p] === '?' || pattern[p] === value[s]) { p++; s++; }
    else if (pattern[p] === '*') { star = p++; mark = s; }
    else if (star >= 0) { p = star + 1; s = ++mark; }
    else return false;
  }
  while (pattern[p] === '*') p++;
  return p === pattern.length;
}
function matcher(pattern: string): (path: string) => boolean {
  const rooted = pattern.startsWith('/'), value = pattern.replace(/^\//, '').replace(/\/$/, ''), parts = value.split('/');
  const prefix = value.split(/[*?]/)[0]!, anchored = rooted || parts.length > 1;
  return (path) => {
    if (path.length > 1000 || anchored && !path.startsWith(prefix)) return false;
    const names = path.split('/');
    if (!anchored) return names.some((name) => segmentMatches(value, name));
    const memo = new Map<string, boolean>();
    const visit = (p: number, s: number): boolean => {
      if (p === parts.length) return true; const key = p + ':' + s, saved = memo.get(key); if (saved !== undefined) return saved;
      const result = parts[p] === '**' ? visit(p + 1, s) || s < names.length && visit(p, s + 1) : s < names.length && segmentMatches(parts[p]!, names[s]!) && visit(p + 1, s + 1);
      memo.set(key, result); return result;
    }; return visit(0, 0);
  };
}
export function reviewOwnership(paths: string[], policy?: OwnershipPolicy): ReviewOwnership {
  const rules = (policy?.rules ?? []).map((rule) => ({ ...rule, matches: matcher(rule.pattern) })).reverse();
  return { policy: policy ? { path: policy.path, ref: policy.ref } : undefined, limitations: policy ? [...policy.limitations, 'Owners are base-revision declarations; team membership, required approvals and completed review are not established.'] : ['No readable base-revision CODEOWNERS declaration was available. Owners are unknown.'],
    files: [...new Set(paths)].sort().map((path) => { const rule = rules.find((rule) => rule.matches(path)); return { path, owners: rule?.owners ?? [], line: rule?.line, status: !policy ? 'unknown' : path.length > 1000 || policy.limitations.length ? 'partial' : rule?.owners.length ? 'declared' : 'unassigned' }; }) };
}
