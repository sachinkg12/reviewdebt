import ts from 'typescript';
import type { SourceFile } from './types.js';
export interface SourceDeclaration { name: string; kind: string; line: number; text: string }
export interface SourceImport { specifier: string; line: number }
export interface SourceFacts { declarations: SourceDeclaration[]; imports: SourceImport[] }
export interface SourceParser { readonly id: string; readonly version: string; supports(path: string): boolean; parse(file: SourceFile): SourceFacts }
export const sourceFactsKey = (parser: SourceParser, file: SourceFile) => `${parser.id}@${parser.version}:${file.path}:${file.digest ?? file.content}`;
const SOURCE = /\.[cm]?[jt]sx?$/i;
type Decl = SourceDeclaration;
type Import = SourceImport;
function parseTypeScript(path: string, content: string): SourceFacts {
  if (!SOURCE.test(path)) return { declarations: [], imports: [] };
  const source = ts.createSourceFile(path, content, ts.ScriptTarget.Latest, true);
  const declarations: Decl[] = [], imports: Import[] = [];
  const line = (n: ts.Node) => source.getLineAndCharacterOfPosition(n.getStart(source)).line + 1;
  function visit(n: ts.Node, parentName = ''): void {
    if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)) {
      imports.push({ specifier: n.moduleSpecifier.text, line: line(n) });
    }
    if (ts.isCallExpression(n) && (n.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(n.expression) && n.expression.text === 'require'))) {
      const arg = n.arguments[0];
      if (arg && ts.isStringLiteral(arg)) imports.push({ specifier: arg.text, line: line(n) });
    }
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(n.left) && (ts.isFunctionExpression(n.right) || ts.isArrowFunction(n.right))) declarations.push({name:n.left.getText(source),kind:'AssignedFunction',line:line(n),text:n.getText(source)});
    const named = ts.isFunctionDeclaration(n) || ts.isClassDeclaration(n) || ts.isInterfaceDeclaration(n) ||
      ts.isTypeAliasDeclaration(n) || ts.isEnumDeclaration(n) || ts.isMethodDeclaration(n);
    let owner = parentName;
    if (named && n.name) {
      const name = parentName ? `${parentName}.${n.name.getText(source)}` : n.name.getText(source);
      declarations.push({ name, kind: ts.SyntaxKind[n.kind]!, line: line(n), text: n.getText(source) });
      if (ts.isClassDeclaration(n)) owner = name;
    }
    if (ts.isVariableStatement(n) && ts.isSourceFile(n.parent)) {
      for (const d of n.declarationList.declarations) if (ts.isIdentifier(d.name)) {
        declarations.push({ name: d.name.text, kind: 'Variable', line: line(d), text: d.getText(source) });
      }
    }
    ts.forEachChild(n, (c) => visit(c, owner));
  }
  visit(source);
  return { declarations, imports };
}

export const typeScriptParser: SourceParser = { id: 'typescript', version: '2', supports: (path) => SOURCE.test(path), parse: (file) => parseTypeScript(file.path, file.content) };
