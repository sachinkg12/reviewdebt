import ts from 'typescript';
import type { AnalysisPlugin, AnalysisContribution } from '../domain/plugins.js';
import { digest } from '../domain/hash.js';
export interface Behavior { name: string; line: number; nullGuards: string[]; throws: string[]; authorization: string[]; code: string }
function facts(path: string, content: string, authorizationHelpers: ReadonlySet<string>): Map<string, Behavior> {
  const file = ts.createSourceFile(path, content, ts.ScriptTarget.Latest, true), result = new Map<string, Behavior>();
  const printer = ts.createPrinter({ removeComments: true }), text = (node: ts.Node) => printer.printNode(ts.EmitHint.Unspecified, node, file).replace(/\s+/g, ' ').trim();
  const add = (name: string, node: ts.FunctionLikeDeclaration) => {
    if (!node.body) return;
    const value: Behavior = { name, line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1, nullGuards: [], throws: [], authorization: [], code: node.getText(file) };
    const visit = (child: ts.Node) => {
      if (child !== node && ts.isFunctionLike(child)) return;
      if (ts.isIfStatement(child)) {
        const condition = text(child.expression);
        let nullComparison = false, authorizationCall = false;
        const inspect = (part: ts.Node) => {
          if (ts.isBinaryExpression(part) && [ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(part.operatorToken.kind)) {
            const nullish = (n: ts.Node) => n.kind === ts.SyntaxKind.NullKeyword || ts.isIdentifier(n) && n.text === 'undefined';
            nullComparison ||= nullish(part.left) || nullish(part.right) || (ts.isTypeOfExpression(part.left) && ts.isStringLiteral(part.right) && part.right.text === 'undefined');
          }
          if (ts.isCallExpression(part)) { const name = ts.isIdentifier(part.expression) ? part.expression.text : ts.isPropertyAccessExpression(part.expression) ? part.expression.name.text : ''; if (authorizationHelpers.has(name)) authorizationCall = true; }
          ts.forEachChild(part, inspect);
        }; inspect(child.expression);
        if (nullComparison) value.nullGuards.push(condition);
        if (authorizationCall) value.authorization.push(condition);
      }
      if (ts.isThrowStatement(child)) value.throws.push(text(child.expression));
      ts.forEachChild(child, visit);
    }; visit(node); result.set(name, value);
  };
  for (const node of file.statements) {
    if (ts.isFunctionDeclaration(node) && node.name) add(node.name.text, node);
    if (ts.isClassDeclaration(node) && node.name) for (const member of node.members) if (ts.isMethodDeclaration(member)) add(`${node.name.text}.${member.name.getText(file)}`, member);
    if (ts.isVariableStatement(node)) for (const variable of node.declarationList.declarations) if (ts.isIdentifier(variable.name) && variable.initializer && (ts.isArrowFunction(variable.initializer) || ts.isFunctionExpression(variable.initializer))) add(variable.name.text, variable.initializer);
  }
  return result;
}
export interface BehaviorRule { id: string; compare(before: Behavior, after: Behavior): string | undefined }
export const behaviorRules: BehaviorRule[] = [
  { id: 'null-condition-removed', compare: (a, b) => a.nullGuards.some((g) => !b.nullGuards.includes(g)) ? 'An explicit null/undefined condition is removed or changed. Check whether a different guard or caller invariant still protects the value.' : undefined },
  { id: 'explicit-throw-changed', compare: (a, b) => JSON.stringify(a.throws) !== JSON.stringify(b.throws) ? 'The explicit throw expressions change. Inspect exception types/messages and the caller failure paths; this is not proof that an exception occurs.' : undefined },
  { id: 'authorization-condition-changed', compare: (a, b) => JSON.stringify(a.authorization) !== JSON.stringify(b.authorization) ? 'A condition involving a named authorization helper changes. Validate the intended authorization policy and all relevant callers.' : undefined },
];
export function createBehaviorPlugin(rules: BehaviorRule[] = behaviorRules, options: { authorizationHelpers?: string[] } = {}): AnalysisPlugin {
  if (new Set(rules.map((r) => r.id)).size !== rules.length) throw new Error('Behavior rule IDs must be unique.');
  const helpers = new Set(options.authorizationHelpers ?? ['authorize', 'hasPermission', 'isAuthorized', 'canAccess']);
  return { id: 'source-behavior', version: '1', analyze({ before, after, changed }) {
    const result: AnalysisContribution = { plugin: 'source-behavior', version: '1', evidence: [], findings: [], limitations: ['Behavior rules compare explicit conditions and throws in supported named JS/TS functions/methods. They do not prove nullability, authorization correctness, reachability, data flow or runtime failures. Equivalent guards can produce review observations.'] };
    for (const c of changed) if (/\.[cm]?[jt]sx?$/.test(c.path)) {
      const aFile = before.files.find((f) => f.path === (c.previousPath ?? c.path)), bFile = after.files.find((f) => f.path === c.path); if (!aFile || !bFile) continue;
      const a = facts(aFile.path, aFile.content, helpers), b = facts(bFile.path, bFile.content, helpers);
      for (const [name, old] of a) { const next = b.get(name); if (!next) continue;
        for (const rule of rules) { const statement = rule.compare(old, next); if (!statement) continue;
          const id = `behavior:${digest({ path: c.path, name, rule: rule.id }).slice(0, 24)}`;
          result.evidence.push({ id, label: `${name}: ${statement}`, contextual: true, sources: [
            { path: aFile.path, ref: before.ref, line: old.line, detail: `Previous ${name}`, code: old.code.slice(0, 1600) },
            { path: bFile.path, ref: after.ref, line: next.line, detail: `Current ${name}`, code: next.code.slice(0, 1600) },
          ] });
          result.findings.push({ id, rule: rule.id, subject: `${c.path}#${name}`, severity: 'medium', category: 'behavior', statement: `${name}: ${statement}`, evidenceIds: [id], paths: [c.path], validation: 'Inspect the complete function, callers and project types; run targeted tests. These are source observations requiring validation.' });
        }
      }
    }
    return result;
  } };
}
export const behaviorPlugin = createBehaviorPlugin();
