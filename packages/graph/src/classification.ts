/** Shared conventional path roles. Additional trusted test roots are data. */
export function isTestSourcePath(path: string, roots: readonly string[] = []): boolean {
  return /(?:^|\/)(?:__tests__|tests?|spec)(?:\/|$)|\.(?:test|spec)\.[^.]+$|(?:^|\/)(?:test_[^/]+\.py|[^/]+_test\.(?:py|go|rs))$/i.test(path)
    || /(?:^|\/)[^/]+(?:Test|Tests|Spec)\.java$/.test(path)
    || roots.some(root => path === root || path.startsWith(root.replace(/\/$/, '') + '/'));
}
export function isProductionSourcePath(path: string, roots: readonly string[] = []): boolean {
  return /\.(?:[cm]?[jt]sx?|py|java|go|rs|rb|kt|swift|c|cc|cpp|h|hpp|cs|vue|svelte)$/i.test(path)
    && !isTestSourcePath(path, roots);
}
