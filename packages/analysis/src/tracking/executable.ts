import ts from 'typescript';
/** Only prove syntax with no executable tokens; unsupported/invalid syntax stays unknown. */
export function nonExecutableLines(path: string, text: string): Set<number> {
  if (!/\.[cm]?[jt]sx?$/i.test(path)) return new Set();
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  if ((source as ts.SourceFile & { parseDiagnostics?: readonly ts.Diagnostic[] }).parseDiagnostics?.length) return new Set();
  const potential = new Set<number>();
  const structural = new Set([ts.SyntaxKind.OpenBraceToken, ts.SyntaxKind.CloseBraceToken, ts.SyntaxKind.OpenParenToken, ts.SyntaxKind.CloseParenToken, ts.SyntaxKind.SemicolonToken, ts.SyntaxKind.CommaToken, ts.SyntaxKind.EndOfFileToken]);
  function visit(node: ts.Node): void {
    if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isImportDeclaration(node) && node.importClause?.isTypeOnly || ts.isExportDeclaration(node) && node.isTypeOnly) return;
    const children = node.getChildren(source);
    if (children.length) { children.forEach(visit); return; }
    if (structural.has(node.kind) || node.getEnd() <= node.getStart(source)) return;
    const first = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    const last = source.getLineAndCharacterOfPosition(node.getEnd() - 1).line + 1;
    for (let line = first; line <= last; line++) potential.add(line);
  }
  visit(source);
  const length = text ? text.replace(/\r\n/g, '\n').split('\n').length - (text.endsWith('\n') ? 1 : 0) : 0;
  return new Set(Array.from({ length }, (_, index) => index + 1).filter(line => !potential.has(line)));
}
