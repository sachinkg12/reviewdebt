import type { ChangeGraph, ChangedPath, Snapshot } from '@reviewdebt/graph';
import type { ReviewEvidence } from '../types.js';

export interface ReviewFinding {
  id: string; rule: string;
  severity: 'high' | 'medium' | 'low' | 'info';
  category: 'compatibility' | 'behavior' | 'coverage';
  statement: string; evidenceIds: string[]; paths: string[];
  validation: string;
  subject?: string;
}
export interface ContractOperation {
  id: string; path: string; method: string; route: string;
  change: 'added' | 'modified' | 'removed' | 'unchanged';
  summary?: string; evidenceIds: string[];
}
export interface AnalysisContribution {
  plugin: string; version: string;
  evidence: ReviewEvidence[]; findings: ReviewFinding[];
  operations?: ContractOperation[];
  limitations: string[];
  coverage?: { status: 'complete' | 'partial'; omittedPaths: string[] };
  graph?: { nodes: import('@reviewdebt/graph').Entity[]; edges: import('@reviewdebt/graph').Edge[];
    entityTypes: { name: string; description: string }[]; relationTypes: { name: string; description: string }[] };
}
export interface PluginInput { before: Snapshot; after: Snapshot; changed: ChangedPath[]; graph: ChangeGraph }
export interface AnalysisPlugin {
  readonly id: string; readonly version: string;
  analyze(input: PluginInput): AnalysisContribution | Promise<AnalysisContribution>;
}
/** Ordered composition; a plugin contributes evidence and findings rather than editing the engine. */
export class AnalysisPlugins {
  private readonly entries = new Map<string, AnalysisPlugin>();
  constructor(plugins: AnalysisPlugin[] = []) { for (const plugin of plugins) this.register(plugin); }
  register(plugin: AnalysisPlugin): this {
    if (!plugin.id || this.entries.has(plugin.id)) throw new Error(`Duplicate or empty analysis plugin: ${plugin.id}`);
    this.entries.set(plugin.id, plugin); return this;
  }
  list(): AnalysisPlugin[] { return [...this.entries.values()]; }
  async analyze(input: PluginInput): Promise<AnalysisContribution[]> {
    const results: AnalysisContribution[] = [];
    for (const plugin of this.entries.values()) {
      try {
        const result = await plugin.analyze(input);
        if (result.plugin !== plugin.id || result.version !== plugin.version) throw new Error('Plugin identity does not match its contribution.');
        if (result.coverage && (!['complete', 'partial'].includes(result.coverage.status) || !Array.isArray(result.coverage.omittedPaths) || result.coverage.omittedPaths.some((p) => typeof p !== 'string'))) throw new Error('Invalid comparison coverage.');
        const ids = new Set(result.evidence.map((e) => e.id));
        if (ids.size !== result.evidence.length || result.findings.some((f) => !f.evidenceIds.length || f.evidenceIds.some((id) => !ids.has(id)))) throw new Error('Plugin produced duplicate or missing evidence references.');
        results.push(result);
      } catch (error) {
        results.push({ plugin: plugin.id, version: plugin.version, evidence: [], findings: [],
          coverage: { status: 'partial', omittedPaths: input.changed.map((c) => c.path) }, limitations: [`Plugin did not complete: ${error instanceof Error ? error.message : 'unknown failure'}`] });
      }
    }
    return results;
  }
}
