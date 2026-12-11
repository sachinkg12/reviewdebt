// Shared source/test path detection. All checks that reason about a
// "test-evidence gap" (missing-tests, ai-indicators, claim-evidence) MUST use
// these helpers so they agree on what counts as a test file — driven by the
// user's config.testPathPatterns, not per-check hardcoded substring regexes.

const SOURCE_EXT_RE = /\.(ts|tsx|js|jsx|mjs|cjs|py|rb|go|rs|java|kt|swift|c|cc|cpp|h|hpp|cs)$/i;

/** A file that typically carries production logic (by extension). */
export function looksLikeSource(path: string): boolean {
  return SOURCE_EXT_RE.test(path);
}

/** Compile a single glob (supporting ** and *) to an anchored RegExp. */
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

/** Build a test-file predicate from config.testPathPatterns. */
export function buildIsTest(patterns: string[]): (path: string) => boolean {
  const compiled = patterns.map(globToRegex);
  return (path) => compiled.some((re) => re.test(path));
}
