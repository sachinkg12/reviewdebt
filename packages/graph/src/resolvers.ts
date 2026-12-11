import ts from 'typescript';
export interface ImportResolutionContext { files: ReadonlyMap<string, { content: string }> }
export interface ImportResolver { readonly id: string; readonly version?: string; resolveAll?(specifier: string, importingPath: string, context: ImportResolutionContext): string[]; readonly cacheScope?: 'configuration' | 'snapshot'; resolve(specifier: string, importingPath: string, context: ImportResolutionContext): string | undefined; blocked?(specifier: string, importingPath: string, context: ImportResolutionContext): boolean }
const ROOT = '/reviewdebt-project/';
export function normalizeSourcePath(path: string): string {
  const parts: string[] = []; for (const p of path.replaceAll('\\', '/').split('/')) { if (p === '..' && parts.length && parts.at(-1) !== '..') parts.pop(); else if (p && p !== '.') parts.push(p); } return parts.join('/');
}
const dirname = (path: string) => path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
const configurations = new WeakMap<ReadonlyMap<string, { content: string }>, Map<string, ProjectConfiguration>>();
export interface ProjectConfiguration { path?: string; options: ts.CompilerOptions; references: string[]; limitations: string[] }
function virtualPath(path: string) { return path.startsWith(ROOT) ? normalizeSourcePath(path.slice(ROOT.length)) : undefined; }
export function projectConfiguration(files: ReadonlyMap<string, { content: string }>, importingPath: string): ProjectConfiguration {
  let directory = dirname(importingPath), configPath: string | undefined;
  for (;;) {
    configPath = ['tsconfig.json', 'jsconfig.json'].map((name) => directory ? `${directory}/${name}` : name).find((p) => files.has(p));
    if (configPath || !directory) break; directory = dirname(directory);
  }
  const key = configPath ?? '(default)'; let cache = configurations.get(files); if (!cache) { cache = new Map(); configurations.set(files, cache); }
  const saved = cache.get(key); if (saved) return saved;
  const limitations: string[] = [], references: string[] = [];
  const host: ts.ParseConfigFileHost = {
    useCaseSensitiveFileNames: true, getCurrentDirectory: () => ROOT.slice(0, -1),
    readDirectory: () => [...files.keys()].filter((p) => /\.[cm]?[jt]sx?$/.test(p)).map((p) => ROOT + p),
    fileExists: (p) => { const local = virtualPath(p); return local !== undefined && files.has(local); },
    readFile: (p) => { const local = virtualPath(p); return local === undefined ? undefined : files.get(local)?.content; },
    onUnRecoverableConfigFileDiagnostic: (d) => limitations.push(ts.flattenDiagnosticMessageText(d.messageText, ' ')),
  };
  const parsed = configPath ? ts.getParsedCommandLineOfConfigFile(ROOT + configPath, {}, host) : undefined;
  for (const error of parsed?.errors ?? []) if (![18002, 18003].includes(error.code)) limitations.push(ts.flattenDiagnosticMessageText(error.messageText, ' '));
  for (const ref of parsed?.projectReferences ?? []) { const path = virtualPath(ref.path); if (path) references.push(path); }
  const result: ProjectConfiguration = { path: configPath, options: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    allowJs: true, ...parsed?.options }, references, limitations };
  cache.set(key, result); return result;
}
export function rootAliases(files: ReadonlyMap<string, { content: string }>): { baseUrl: string; paths: Record<string, string[]> } {
  const config = projectConfiguration(files, 'index.ts'), base = typeof config.options.baseUrl === 'string' ? virtualPath(config.options.baseUrl) ?? '' : '';
  return { baseUrl: base, paths: config.options.paths ?? {} };
}
export const tsconfigAliasResolver: ImportResolver = { id: 'tsconfig-projects', version: '2', cacheScope: 'configuration', resolve(specifier, path, { files }) {
  const { options } = projectConfiguration(files, path);
  const found = ts.resolveModuleName(specifier, ROOT + path, options, {
    fileExists: (p) => { const local = virtualPath(p); return local !== undefined && files.has(local); },
    readFile: (p) => { const local = virtualPath(p); return local === undefined ? undefined : files.get(local)?.content; },
    directoryExists: (p) => { const local = virtualPath(p + '/'); return local !== undefined && (!local || [...files.keys()].some((f) => f.startsWith(local.replace(/\/$/, '') + '/'))); },
    getCurrentDirectory: () => ROOT.slice(0, -1), getDirectories: () => [],
  }).resolvedModule?.resolvedFileName;
  return found ? virtualPath(found) : undefined;
} };
interface PackageEntry { root: string; name: string; data: Record<string, unknown> }
const packageCache = new WeakMap<ReadonlyMap<string, { content: string }>, PackageEntry[]>();
function packages(files: ReadonlyMap<string, { content: string }>): PackageEntry[] {
  const cached = packageCache.get(files); if (cached) return cached;
  const result: PackageEntry[] = [];
  for (const [path, source] of files) if (/(?:^|\/)package\.json$/.test(path)) try {
    const data = JSON.parse(source.content); if (typeof data.name === 'string') result.push({ root: dirname(path), name: data.name, data });
  } catch { /* Invalid manifests remain unresolved source data. */ }
  result.sort((a, b) => b.name.length - a.name.length); packageCache.set(files, result); return result;
}
function workspace(specifier: string, files: ImportResolutionContext['files']) { return packages(files).find((p) => specifier === p.name || specifier.startsWith(p.name + '/')); }
function candidate(stem: string, files: ImportResolutionContext['files']): string | undefined {
  const normalized = normalizeSourcePath(stem), bare = normalized.replace(/\.[cm]?jsx?$/, '');
  return [normalized, ...['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.json'].map((s) => bare + s), '/index.ts', '/index.tsx', '/index.js'].map((p) => p.startsWith('/index') ? normalized + p : p).find((p) => files.has(p));
}
function exportTargets(value: unknown, capture: string): string[] {
  if (typeof value === 'string') return [value.replaceAll('*', capture)];
  if (Array.isArray(value)) return value.flatMap((v) => exportTargets(v, capture));
  if (value && typeof value === 'object') {
    const data = value as Record<string, unknown>;
    for (const condition of ['types', 'import', 'default']) if (data[condition] !== undefined) return exportTargets(data[condition], capture);
  }
  return [];
}
export const workspaceExportResolver: ImportResolver = { id: 'workspace-exports', version: '1', cacheScope: 'configuration', blocked: (specifier, _path, { files }) => !!workspace(specifier, files)?.data.exports,
  resolve(specifier, _path, { files }) {
    const pkg = workspace(specifier, files); if (!pkg) return;
    const subpath = specifier === pkg.name ? '.' : './' + specifier.slice(pkg.name.length + 1), value = pkg.data.exports;
    let targets: string[] = [];
    if (value !== undefined) {
      if (typeof value === 'string' || Array.isArray(value) || value && typeof value === 'object' && !Object.keys(value).some((k) => k.startsWith('.'))) targets = subpath === '.' ? exportTargets(value, '') : [];
      else if (value && typeof value === 'object') for (const [pattern, target] of Object.entries(value).sort(([a], [b]) => b.replace('*', '').length - a.replace('*', '').length)) {
        const star = pattern.indexOf('*');
        if (star < 0 ? pattern !== subpath : !subpath.startsWith(pattern.slice(0, star)) || !subpath.endsWith(pattern.slice(star + 1))) continue;
        targets = exportTargets(target, star < 0 ? '' : subpath.slice(star, pattern.slice(star + 1) ? -pattern.slice(star + 1).length : undefined)); break;
      }
    } else targets = subpath === '.' ? [pkg.data.types, pkg.data.module, pkg.data.main, './src/index.ts'].filter((v): v is string => typeof v === 'string') : [subpath];
    for (const target of targets) {
      if (!target.startsWith('./') && value !== undefined) continue;
      const local = normalizeSourcePath(`${pkg.root}/${target}`); if (pkg.root && !local.startsWith(pkg.root + '/')) continue;
      const found = candidate(local, files); if (found) return found;
    }
    return;
  },
};
export const defaultImportResolvers = [tsconfigAliasResolver, workspaceExportResolver];
export function resolveRepositoryImport(specifier: string, path: string, context: ImportResolutionContext, resolvers: ImportResolver[] = defaultImportResolvers): string | undefined {
  for (const resolver of resolvers) { const found = resolver.resolve(specifier, path, context); if (found && context.files.has(found)) return found; if (resolver.blocked?.(specifier, path, context)) return; }
  if (specifier.startsWith('.')) return candidate(dirname(path) + '/' + specifier, context.files);
  return workspaceExportResolver.resolve(specifier, path, context);
}

export function resolveRepositoryImports(specifier: string, path: string, context: ImportResolutionContext, resolvers: ImportResolver[] = defaultImportResolvers): string[] {
  for (const resolver of resolvers) {
    const many = resolver.resolveAll?.(specifier, path, context)?.filter((p) => context.files.has(p));
    if (many?.length) return many;
    const one = resolver.resolve(specifier, path, context); if (one && context.files.has(one)) return [one];
    if (resolver.blocked?.(specifier, path, context)) return [];
  }
  const one = resolveRepositoryImport(specifier, path, context, []); return one ? [one] : [];
}
