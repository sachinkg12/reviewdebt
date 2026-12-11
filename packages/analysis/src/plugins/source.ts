import { digest } from '../domain/hash.js';
import type { AnalysisPlugin, AnalysisContribution, PluginInput } from '../domain/plugins.js';
export const sourceCompatibilityPlugin = {
  id: 'source-compatibility', version: '2',
  analyze({ graph }: PluginInput): AnalysisContribution {
    const evidence = (graph.review?.callChecks ?? []).map((check) => ({ id: `source:${check.callId}`, label: check.statement, contextual: true, sources: check.evidence }));
    const findings = (graph.review?.callChecks ?? []).filter((c) => c.status === 'too-few').map((check) => ({
      id: `source:${check.callId}:missing-argument`, rule: 'required-argument-added', severity: 'high' as const, category: 'compatibility' as const,
      subject: `${check.targetId}:${graph.review?.calls.find((c) => c.id === check.callId)?.caller ?? ''}:${digest(check.evidence[0]?.code ?? check.statement).slice(0, 16)}`,
      statement: check.statement, evidenceIds: [`source:${check.callId}`], paths: [...new Set(check.evidence.map((e) => e.path))],
      validation: 'Run the project type checker and exercise the caller with the intended input. Static argument counts do not establish runtime behavior.',
    }));
    return { plugin: 'source-compatibility', version: '2', evidence, findings, coverage: { status: graph.review?.callChecks.some((c) => c.status === 'not-checked') ? 'partial' : 'complete', omittedPaths: graph.review?.callChecks.filter((c) => c.status === 'not-checked').flatMap((c) => c.evidence.map((e) => e.path)) ?? [] }, limitations: graph.review?.limitations ?? ['No supported source-call analysis was available.'] };
  },
} satisfies AnalysisPlugin;
