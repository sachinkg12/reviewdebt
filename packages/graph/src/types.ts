export type Change = 'added' | 'modified' | 'removed' | 'unchanged';
export type EntityKind = 'component' | 'file' | 'symbol' | 'test' | 'external' | (string & {});
export type Relation = 'contains' | 'declares' | 'imports' | (string & {});
export interface SourceFile { path: string; content: string; digest?: string }
export interface Snapshot { ref: string; files: SourceFile[] }
export interface ComponentRule { name: string; prefix: string; description?: string }
export interface Evidence { path: string; line: number; ref: string; detail: string }
export interface SourceEvidence extends Evidence { endLine: number; code: string }
export interface FunctionVersion {
  signature: string;
  requiredArguments: number;
  maximumArguments: number | null;
  evidence: SourceEvidence;
  /** Limited to straightforward TypeScript signatures; complex cases remain manual. */
  checkable: boolean;
}
export interface FunctionChange {
  id: string; name: string; path: string; component: string;
  change: Change; before?: FunctionVersion; after?: FunctionVersion;
  signatureChanged: boolean;
  exposure?: 'exported' | 'internal' | 'method' | 'constructor';
}
export interface ResolvedCall {
  id: string; caller: string; callee: string; targetId: string;
  component: string; targetComponent: string;
  suppliedArguments: number | null; evidence: SourceEvidence;
  change: 'added' | 'unchanged';
}
export interface CallCheck {
  callId: string; targetId: string;
  status: 'too-few' | 'count-matches' | 'not-checked';
  statement: string; evidence: SourceEvidence[];
}
export interface SourceObservation {
  id: string; component: string; functionName?: string;
  kind: 'call-added' | 'condition-added' | 'state-added';
  statement: string; evidence: SourceEvidence;
}
export interface SourceReview {
  functions: FunctionChange[];
  calls: ResolvedCall[];
  callChecks: CallCheck[];
  observations: SourceObservation[];
  limitations: string[];
}
export interface Entity {
  id: string;
  kind: EntityKind;
  label: string;
  component: string;
  change: Change;
  path?: string;
  symbolKind?: string;
  before?: Evidence;
  after?: Evidence;
  potentiallyAffected: boolean;
  addedLines: number;
  deletedLines: number;
}
export interface Edge {
  id: string;
  source: string;
  target: string;
  relation: Relation;
  change: Change;
  evidence: Evidence[];
}
export interface ChangedPath { path: string; previousPath?: string; status?: 'added' | 'modified' | 'deleted' | 'renamed' | 'copied'; addedLines?: number; deletedLines?: number }
export interface ResolvedImportFact { specifier: string; line: number; target?: string }
export const importFactsKey = (ref: string, path: string) => `${ref}\0${path}`;
export interface GraphOptions { comparisonAnalysis?: boolean; testRoots?: readonly string[]; includeAll?: boolean; resolvedImports?: ReadonlyMap<string, ResolvedImportFact[]>; components?: ComponentRule[]; parsers?: import('./parsers.js').SourceParser[]; importResolvers?: import('./resolvers.js').ImportResolver[]; sourceFacts?: ReadonlyMap<string, import('./parsers.js').SourceFacts> }
export interface ChangeGraph {
  schemaVersion: '1.0.0';
  baseRef: string;
  headRef: string;
  nodes: Entity[];
  edges: Edge[];
  /** Full indexed import inventory for invalidation, beyond the displayed change neighborhood. */
  dependencies?: { source: string; target: string; change: Change }[];
  /** Additive source analysis; absent in older saved reports. */
  review?: SourceReview;
  ontology: {
    entityTypes: { name: EntityKind; description: string }[];
    relationTypes: { name: Relation; description: string }[];
  };
  metrics: {
    changedFiles: number;
    changedComponents: number;
    changedSymbols: number;
    potentiallyAffectedFiles: number;
    connectedTests: number;
    addedDependencies: number;
    removedDependencies: number;
    parsedFiles: number;
    unsupportedFiles: number;
    unresolvedImports: number;
  };
  limitations: string[];
}
