import ts from 'typescript';
import { resolveRepositoryImport } from './resolvers.js';
import type { ImportResolver } from './resolvers.js';
import type { ChangeGraph, FunctionChange, FunctionVersion, ResolvedCall, Snapshot, SourceEvidence, SourceObservation, SourceReview } from './types.js';

type Callable = ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression | ts.MethodDeclaration | ts.ConstructorDeclaration;
interface FunctionInfo { id: string; name: string; path: string; node: Callable; version: FunctionVersion; text: string; signatureKey: string; exposure: FunctionChange['exposure'] }
const ROOT = '/reviewdebt/';
const SOURCE = /\.[cm]?[jt]sx?$/i;
const typed = (path: string) => /\.[cm]?tsx?$/i.test(path);
const compact = (s: string) => s.replace(/\s+/g, ' ').trim();
const printer = ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed });
const print = (node: ts.Node) => printer.printNode(ts.EmitHint.Unspecified, node, node.getSourceFile());
function fingerprint(node: ts.Node): string {
  const shape = (n: ts.Node): unknown => {
    const children: unknown[] = [];
    ts.forEachChild(n, (child) => { children.push(shape(child)); });
    const flags = ts.isVariableDeclarationList(n) ? n.flags & ts.NodeFlags.BlockScoped : 0;
    const operator = ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n) ? n.operator : 0;
    const text = ts.isIdentifier(n) || ts.isStringLiteralLike(n) || ts.isNumericLiteral(n) || ts.isJsxText(n) ? n.text : n.getText();
    return [n.kind, flags, operator, children.length ? children : text];
  };
  return JSON.stringify(shape(node));
}

/** A virtual compiler host: resolution reads only the supplied Git snapshot, never disk or project plugins. */
function index(snapshot: Snapshot, resolvers?: ImportResolver[]) {
  const sources = new Map(snapshot.files.filter((f) => SOURCE.test(f.path)).map((f) => {
    const path = ROOT + f.path;
    return [path, ts.createSourceFile(path, f.content, ts.ScriptTarget.Latest, true)] as const;
  }));
  const directories = new Set<string>();
  for (const path of sources.keys()) {
    const pieces = path.split('/');
    for (let i = 1; i < pieces.length; i++) directories.add(pieces.slice(0, i).join('/'));
  }
  const host: ts.CompilerHost = {
    getSourceFile: (path) => sources.get(path),
    getDefaultLibFileName: () => ROOT + '__no_lib__.d.ts',
    writeFile: () => {}, getCurrentDirectory: () => ROOT.slice(0, -1),
    getDirectories: () => [], directoryExists: (path) => directories.has(path.replace(/\/$/, '')),
    fileExists: (path) => sources.has(path), readFile: (path) => sources.get(path)?.text,
    getCanonicalFileName: (path) => path, useCaseSensitiveFileNames: () => true, getNewLine: () => '\n',
  };
  const files = new Map(snapshot.files.map((f) => [f.path, f]));
  host.resolveModuleNames = (names, containing) => names.map((name) => {
    const resolved = resolveRepositoryImport(name, containing.slice(ROOT.length), { files }, resolvers);
    return resolved && sources.has(ROOT + resolved) ? { resolvedFileName: ROOT + resolved, extension: resolved.endsWith('.tsx') ? ts.Extension.Tsx : resolved.endsWith('.jsx') ? ts.Extension.Jsx : /\.[cm]?js$/.test(resolved) ? ts.Extension.Js : ts.Extension.Ts } : undefined;
  });
  const program = ts.createProgram([...sources.keys()], {
    target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    allowJs: true, noLib: true, noEmit: true, skipLibCheck: true,
  }, host);
  const checker = program.getTypeChecker();
  const functions = new Map<string, FunctionInfo>();
  const byDeclaration = new Map<ts.Declaration, FunctionInfo>();
  const evidence = (node: ts.Node, detail: string): SourceEvidence => {
    const sf = node.getSourceFile();
    return { path: sf.fileName.slice(ROOT.length), ref: snapshot.ref,
      line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
      endLine: sf.getLineAndCharacterOfPosition(node.getEnd()).line + 1, code: node.getText(sf), detail };
  };
  for (const source of sources.values()) {
    const module = checker.getSymbolAtLocation(source);
    const exported = new Set(module ? checker.getExportsOfModule(module).map((s) =>
      s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s) : []);
    const add = (name: ts.Node, node: Callable, declaration: ts.Declaration, owner = '', assignedName?: string) => {
      const symbol = checker.getSymbolAtLocation(name);
      if ((!symbol && !assignedName) || !node.body) return;
      const constructor = ts.isConstructorDeclaration(node);
      const displayName = assignedName ?? (constructor ? `${owner}.constructor` : owner ? `${owner}.${name.getText(source)}` : name.getText(source));
      const parameters = node.parameters.filter((p) => p.name.getText(source) !== 'this');
      let requiredArguments = 0;
      parameters.forEach((p, i) => { if (!p.questionToken && !p.initializer && !p.dotDotDotToken) requiredArguments = i + 1; });
      const overload = constructor ? (node.parent as ts.ClassDeclaration).members.filter(ts.isConstructorDeclaration).length > 1
        : (symbol?.declarations?.filter((d) => ts.isFunctionDeclaration(d) || ts.isMethodDeclaration(d)).length ?? 0) > 1;
      const rest = parameters.find((p) => p.dotDotDotToken);
      const simpleRest = !rest || (ts.isIdentifier(rest.name) && (!rest.type || ts.isArrayTypeNode(rest.type)));
      const hasVoidParameter = parameters.some((p) => {
        let found = false;
        const visit = (n: ts.Node) => { if (n.kind === ts.SyntaxKind.VoidKeyword) found = true; ts.forEachChild(n, visit); };
        if (p.type) visit(p.type);
        return found;
      });
      const resultType = ts.isConstructorDeclaration(node) ? undefined : node.type;
      const path = source.fileName.slice(ROOT.length), id = `${path}#${displayName}`;
      const info: FunctionInfo = { id, name: displayName, path, node, text: fingerprint(node), exposure: constructor ? 'constructor' : owner ? 'method' : assignedName?.startsWith('exports.') || assignedName?.startsWith('module.exports.') || !!symbol && exported.has(symbol) ? 'exported' : 'internal',
        signatureKey: JSON.stringify([parameters.map(fingerprint), resultType ? fingerprint(resultType) : '']), version: {
        signature: `${displayName}(${parameters.map(print).join(', ')})${resultType ? ': ' + print(resultType) : ''}`,
        requiredArguments, maximumArguments: rest ? null : parameters.length,
        evidence: evidence(node, `Function or method ${displayName}`), checkable: typed(path) && !overload && simpleRest && !hasVoidParameter,
      } };
      functions.set(id, info); byDeclaration.set(declaration, info); byDeclaration.set(node, info);
      // A default export's symbol is named "default"; its declaration still resolves to the local function.
      for (const d of symbol?.declarations ?? []) byDeclaration.set(d, info);
    };
    for (const statement of source.statements) {
      if (ts.isExpressionStatement(statement) && ts.isBinaryExpression(statement.expression)) {
        const assignment = statement.expression, left = assignment.left, right = assignment.right;
        if (assignment.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(left) && (ts.isFunctionExpression(right) || ts.isArrowFunction(right))) add(left.name, right, right, '', left.getText(source));
      }
      if (ts.isFunctionDeclaration(statement) && statement.name) add(statement.name, statement, statement);
      if (ts.isVariableStatement(statement)) for (const d of statement.declarationList.declarations) {
        if (ts.isIdentifier(d.name) && d.initializer && (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer))) add(d.name, d.initializer, d);
      }
      if (ts.isClassDeclaration(statement) && statement.name) for (const member of statement.members) {
        if (ts.isConstructorDeclaration(member)) add(statement.name, member, member, statement.name.text);
        if (ts.isMethodDeclaration(member) && (ts.isIdentifier(member.name) || ts.isStringLiteral(member.name) || ts.isPrivateIdentifier(member.name))) add(member.name, member, member, statement.name.text);
        if (ts.isPropertyDeclaration(member) && (ts.isIdentifier(member.name) || ts.isPrivateIdentifier(member.name)) && member.initializer && (ts.isArrowFunction(member.initializer) || ts.isFunctionExpression(member.initializer))) add(member.name, member.initializer, member, statement.name.text);
      }
    }
  }
  const calls: { info: FunctionInfo; node: ts.CallExpression | ts.NewExpression; caller: string; evidence: SourceEvidence }[] = [];
  for (const source of sources.values()) {
    const visit = (node: ts.Node, caller: string, owner = '') => {
      if (ts.isClassDeclaration(node) && node.name) owner = node.name.text;
      if (ts.isFunctionDeclaration(node) && node.name) caller = node.name.text;
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer &&
        (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))) caller = node.name.text;
      if (ts.isMethodDeclaration(node)) caller = `${owner}.${node.name.getText(source)}`;
      if (ts.isConstructorDeclaration(node)) caller = `${owner}.constructor`;
      if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
        let symbol = checker.getSymbolAtLocation(ts.isPropertyAccessExpression(node.expression) ? node.expression.name : node.expression);
        if (symbol?.flags && (symbol.flags & ts.SymbolFlags.Alias)) symbol = checker.getAliasedSymbol(symbol);
        const info = symbol?.declarations?.map((d) => byDeclaration.get(d)).find(Boolean);
        if (info && (ts.isNewExpression(node) === (info.exposure === 'constructor'))) calls.push({ info, node, caller, evidence: evidence(node, `Call to ${info.name}`) });
      }
      ts.forEachChild(node, (child) => visit(child, caller, owner));
    };
    visit(source, '(module)');
  }
  return { sources, functions, calls, evidence };
}

function bodyFacts(node: Callable) {
  const facts: { kind: SourceObservation['kind']; node: ts.Node }[] = [];
  const visit = (n: ts.Node) => {
    // Nested functions are independent; do not attribute their body to this function.
    if (n !== node && ts.isFunctionLike(n)) return;
    if (ts.isCallExpression(n)) facts.push({ kind: 'call-added', node: n });
    if (ts.isIfStatement(n)) facts.push({ kind: 'condition-added', node: n });
    ts.forEachChild(n, visit);
  };
  visit(node);
  return facts;
}

/** Conservative source observations, not a full compiler run or a prediction of production behavior. */
export function analyzeSourceChanges(base: Snapshot, head: Snapshot, graph: ChangeGraph, resolvers?: ImportResolver[]): SourceReview {
  const before = index(base, resolvers), after = index(head, resolvers);
  const components = new Map(graph.nodes.filter((n) => n.path && n.kind !== 'symbol').map((n) => [n.path!, n.component]));
  const functions: FunctionChange[] = [];
  const observations: SourceObservation[] = [];
  for (const id of [...new Set([...before.functions.keys(), ...after.functions.keys()])].sort()) {
    const a = before.functions.get(id), b = after.functions.get(id), f = b ?? a!;
    if (a?.text === b?.text || !components.has(f.path)) continue;
    functions.push({ id, name: f.name, path: f.path, component: components.get(f.path)!,
      change: !a ? 'added' : !b ? 'removed' : 'modified', before: a?.version, after: b?.version,
      signatureChanged: a?.signatureKey !== b?.signatureKey, exposure: f.exposure });
    if (b) {
      const prior = new Set(a ? bodyFacts(a.node).map((v) => `${v.kind}:${fingerprint(v.node)}`) : []);
      for (const fact of bodyFacts(b.node)) if (!prior.has(`${fact.kind}:${fingerprint(fact.node)}`)) {
        observations.push({ id: `${id}:${fact.kind}:${fact.node.pos}`, component: components.get(f.path)!, functionName: f.name,
          kind: fact.kind, statement: fact.kind === 'call-added' ? `Added or changed call in ${f.name}` : `Added or changed condition in ${f.name}`,
          evidence: after.evidence(fact.node, compact(fact.node.getText()).slice(0, 180)) });
      }
    }
  }
  // A module-level initialized variable has a different lifetime from a local variable.
  for (const [file, source] of after.sources) {
    const path = file.slice(ROOT.length), component = components.get(path);
    if (!component || before.sources.get(file)?.text === source.text) continue;
    const prior = new Set(before.sources.get(file)?.statements.filter(ts.isVariableStatement).map(fingerprint) ?? []);
    for (const n of source.statements) if (ts.isVariableStatement(n) && !prior.has(fingerprint(n)) && n.declarationList.declarations.some((d) => d.initializer && (ts.isNewExpression(d.initializer) || ts.isObjectLiteralExpression(d.initializer) || ts.isArrayLiteralExpression(d.initializer) || ts.isCallExpression(d.initializer)))) {
      observations.push({ id: `${path}:state:${n.pos}`, component, kind: 'state-added', statement: 'New or changed module-level initialization', evidence: after.evidence(n, 'Module-level initialization') });
    }
  }
  const priorCalls = new Set(before.calls.map((c) => `${c.evidence.path}:${c.info.id}:${fingerprint(c.node)}`));
  const calls: ResolvedCall[] = after.calls.filter((c) => components.has(c.evidence.path) && components.has(c.info.path)).map((c) => ({
    id: `call:${c.evidence.path}:${c.node.getStart()}:${c.info.id}`, targetId: c.info.id,
    caller: c.caller, callee: c.info.name, component: components.get(c.evidence.path)!, targetComponent: components.get(c.info.path)!,
    suppliedArguments: c.node.arguments?.some(ts.isSpreadElement) ? null : c.node.arguments?.length ?? 0, evidence: c.evidence,
    change: priorCalls.has(`${c.evidence.path}:${c.info.id}:${fingerprint(c.node)}`) ? 'unchanged' : 'added',
  }));
  const callChecks: SourceReview['callChecks'] = [];
  for (const f of functions) {
    // Report only newly stricter existing interfaces. Unrelated pre-existing mistakes are outside this check.
    if (!f.before || !f.after || f.after.requiredArguments <= f.before.requiredArguments) continue;
    for (const call of calls.filter((c) => c.targetId === f.id)) {
      const count = call.suppliedArguments;
      const checkable = f.after.checkable && f.before.checkable && count !== null && typed(call.evidence.path);
      const tooFew = checkable && count! < f.after.requiredArguments && count! >= f.before.requiredArguments;
      const matches = checkable && count! >= f.after.requiredArguments && (f.after.maximumArguments === null || count! <= f.after.maximumArguments);
      callChecks.push({ callId: call.id, targetId: f.id,
        status: tooFew ? 'too-few' : matches ? 'count-matches' : 'not-checked',
        statement: tooFew ? `${call.caller} supplies ${count} argument${count === 1 ? '' : 's'}; ${f.name} now requires ${f.after.requiredArguments}.`
          : matches ? `${call.caller} supplies ${count} argument${count === 1 ? '' : 's'}, matching the new parameter count of ${f.name}.`
          : `Argument compatibility for this call to ${f.name} requires manual inspection.`,
        evidence: [call.evidence, f.after.evidence, f.before.evidence] });
    }
  }
  return { functions, calls, callChecks, observations, limitations: [
    'Function changes and call sites cover named top-level functions, named-class methods/properties, and explicit constructors resolved within these JavaScript/TypeScript snapshots. Imports alone are not calls.',
    'Argument-count checks cover TypeScript calls to existing functions with newly required parameters. Overloads, complex rest parameters, void parameters, spread calls, and JavaScript callers are left for manual review.',
    'Only root tsconfig path mappings are read as data. External types, type compatibility, inherited compiler configuration, dynamic dispatch, external consumers, and runtime behavior are not checked. A matching argument count does not establish a correct call.',
    'Source observations identify changed calls, conditions, and module initializations. They do not infer business intent or prove a defect. Tests have not been executed by this analysis.',
  ] };
}
