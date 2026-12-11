import type { SourceParser, SourceFacts, SourceDeclaration } from './parsers.js';
import type { ImportResolver } from './resolvers.js';
/** These adapters extract a documented lexical subset; they do not claim compiler/type/call analysis. */
function braces(text: string, start: number): string {
  let depth = 0, quote = '', comment = ''; const open = text.indexOf('{', start); if (open < 0) return text.slice(start, text.indexOf('\n', start) < 0 ? undefined : text.indexOf('\n', start));
  for (let i = open; i < text.length; i++) {
    const c = text[i]!, next = text[i + 1];
    if (comment === 'line') { if (c === '\n') comment = ''; continue; }
    if (comment === 'block') { if (c === '*' && next === '/') { comment = ''; i++; } continue; }
    if (quote) { if (c === '\\' && quote !== '`') i++; else if (c === quote) quote = ''; continue; }
    if (c === '/' && next === '/') { comment = 'line'; i++; continue; } if (c === '/' && next === '*') { comment = 'block'; i++; continue; }
    if ('"\'`'.includes(c)) { quote = c; continue; }
    if (c === '{') depth++; if (c === '}' && --depth === 0) return text.slice(start, i + 1);
  }
  return text.slice(start);
}
function masked(source: string, python = false, keepStrings = false): string {
  const pattern = python ? /#[^\n]*|(?:[rubf]*)(?:"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/gi : /\/\*[\s\S]*?\*\/|\/\/[^\n]*|"""[\s\S]*?"""|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`[^`]*`/g;
  return source.replace(pattern, (match) => keepStrings && !match.startsWith('//') && !match.startsWith('/*') ? match : match.replace(/[^\n]/g, ' '));
}
const lineAt = (text: string, index: number) => text.slice(0, index).split('\n').length;
export const pythonParser: SourceParser = { id: 'python-declarations', version: '1', supports: (p) => p.endsWith('.py'), parse({ content }) {
  const result: SourceFacts = { declarations: [], imports: [] }, original = content.split('\n'), lines = masked(content, true).split('\n'); let triple = '';
  const owners: { indent: number; name: string }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!, stripped = line.trim();
    if (triple) { if (stripped.includes(triple)) triple = ''; continue; }
    if (stripped.startsWith('#')) continue;
    const delimiter = stripped.match(/^(?:[rubf]*)('''|""")/i)?.[1];
    if (delimiter) { if (stripped.indexOf(delimiter, stripped.indexOf(delimiter) + 3) < 0) triple = delimiter; continue; }
    const declaration = line.match(/^(\s*)(?:async\s+)?(def|class)\s+([A-Za-z_]\w*)\b/);
    if (declaration) {
      const indent = declaration[1]!.replaceAll('\t', '    ').length; while (owners.length && owners.at(-1)!.indent >= indent) owners.pop();
      const name = [...owners.map((o) => o.name), declaration[3]!].join('.'); let end = i + 1;
      while (end < lines.length && (!lines[end]!.trim() || lines[end]!.match(/^\s*/)?.[0].replaceAll('\t', '    ').length! > indent)) end++;
      result.declarations.push({ name, kind: declaration[2] === 'class' ? 'PythonClass' : 'PythonFunction', line: i + 1, text: original.slice(i, end).join('\n') }); owners.push({ indent, name: declaration[3]! });
    }
    const from = line.match(/^\s*from\s+([.\w]+)\s+import\s+([^#]+)/);
    if (from) { result.imports.push({ specifier: from[1]!, line: i + 1 }); for (const name of from[2]!.split(',')) { const identifier = name.trim().match(/^([A-Za-z_]\w*)/)?.[1]; if (identifier) result.imports.push({ specifier: `${from[1]!.replace(/\.$/, '')}.${identifier}`, line: i + 1 }); } }
    const imported = line.match(/^\s*import\s+([^#]+)/); if (imported) for (const name of imported[1]!.split(',')) { const specifier = name.trim().match(/^[\w.]+/)?.[0]; if (specifier) result.imports.push({ specifier, line: i + 1 }); }
  }
  return result;
} };
export const javaParser: SourceParser = { id: 'java-declarations', version: '1', supports: (p) => p.endsWith('.java'), parse({ content }) {
  const clean = masked(content);
  const declarations: SourceDeclaration[] = [...clean.matchAll(/\b(class|interface|enum|record)\s+([A-Za-z_$][\w$]*)/g)].map((m) => ({ name: m[2]!, kind: 'Java' + m[1], line: lineAt(content, m.index!), text: braces(content, m.index!) }));
  return { declarations, imports: [...clean.matchAll(/^\s*import\s+(?:static\s+)?([\w.*]+)\s*;/gm)].map((m) => ({ specifier: m[1]!, line: lineAt(content, m.index!) })) };
} };
export const goParser: SourceParser = { id: 'go-declarations', version: '1', supports: (p) => p.endsWith('.go'), parse({ content }) {
  const clean = masked(content);
  const lexical = [...masked(content, false, true).matchAll(/"(?:\\.|[^"\\])*"|`[^`]*`|[A-Za-z_]\w*|[^\s]/g)];
  const imports: SourceFacts['imports'] = [];
  for (let i = 0; i < lexical.length; i++) if (lexical[i]![0] === 'import') {
    const start = lexical[i]!.index!; let block = lexical[i + 1]?.[0] === '('; i += block ? 2 : 1;
    for (; i < lexical.length; i++) { const value = lexical[i]![0]; if (value.startsWith('"')) { imports.push({ specifier: value.slice(1, -1), line: lineAt(content, start) }); if (!block) break; } else if (value === ')' || value === ';' || !block && !/^[\w.]$/.test(value) && !/^\w+$/.test(value)) break; }
  }
  const declarations = [...clean.matchAll(/^[\t ]*(func\s+(?:\([^)]*\)\s+)?|type\s+)([A-Za-z_]\w*)/gm)].map((m) => ({ name: m[2]!, kind: m[1]!.trim().startsWith('func') ? 'GoFunction' : 'GoType', line: lineAt(content, m.index!), text: braces(content, m.index!) }));
  return { declarations, imports };
} };
export const languageParsers = [pythonParser, javaParser, goParser];
export const languageImportResolver: ImportResolver = { id: 'language-imports', version: '1', cacheScope: 'configuration', resolve: (specifier, path, context) => languageImportResolver.resolveAll!(specifier, path, context)[0],
  resolveAll(specifier, path, { files }) {
    const paths = [...files.keys()].sort(), directory = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
    if (path.endsWith('.py')) {
      const relative = specifier.match(/^\.+/)?.[0].length ?? 0, module = specifier.slice(relative).replaceAll('.', '/');
      const base = relative ? directory.split('/').slice(0, Math.max(0, directory.split('/').length - relative + 1)).join('/') : '';
      const target = (base ? base + '/' : '') + module;
      return paths.filter((p) => p === target + '.py' || p === target + '/__init__.py' || !relative && (p.endsWith('/' + target + '.py') || p.endsWith('/' + target + '/__init__.py')));
    }
    if (path.endsWith('.java')) {
      const parts = specifier.split('.'), wildcard = parts.at(-1) === '*'; if (wildcard) parts.pop();
      for (let end = parts.length; end > 0; end--) { const suffix = parts.slice(0, end).join('/'); const matches = paths.filter((p) => p.endsWith('.java') && (wildcard ? p.includes('/' + suffix + '/') && !p.slice(p.indexOf('/' + suffix + '/') + suffix.length + 2).includes('/') : p === suffix + '.java' || p.endsWith('/' + suffix + '.java'))); if (matches.length) return matches; }
    }
    if (path.endsWith('.go')) for (const [modPath, file] of files) if (modPath === 'go.mod' || modPath.endsWith('/go.mod')) {
      const module = file.content.match(/^\s*module\s+(\S+)/m)?.[1]; if (!module || specifier !== module && !specifier.startsWith(module + '/')) continue;
      const root = modPath.slice(0, -6), suffix = specifier.slice(module.length).replace(/^\//, ''), target = root + suffix;
      return paths.filter((p) => p.endsWith('.go') && !p.endsWith('_test.go') && (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '') === target.replace(/\/$/, ''));
    }
    return [];
  },
};
