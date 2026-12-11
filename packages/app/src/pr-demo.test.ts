import { describe, expect, it } from 'vitest';
import { prDemo } from './pr-demo.js';

describe('pull request demo', () => {
  it('recomputes actual graph and context results when the follow-up revision is selected', () => {
    const initial = prDemo(), updated = prDemo('followup');
    expect(initial.analysis.graph.metrics.changedFiles).toBe(3);
    expect(updated.analysis.graph.metrics.changedFiles).toBe(5);
    expect(initial.analysis.graph.metrics.potentiallyAffectedFiles).toBe(2);
    expect(updated.analysis.graph.metrics.potentiallyAffectedFiles).toBe(0);
    expect(updated.analysis.graph.headRef).not.toBe(initial.analysis.graph.headRef);
    expect(initial.commentMarkdown).toContain('```mermaid');
    expect(initial.commentMarkdown.trim().split('\n').at(-1)).toBe('<!-- reviewdebt-report -->');
    expect(updated.commentMarkdown).toContain('src/checkout/submit.ts');
    expect(updated.evidence.limits.join(' ')).toContain('No model review');
  });
  it('computes the caller mismatch and its repair rather than selecting hand-written fixture advice', () => {
    const initial = prDemo(), updated = prDemo('followup');
    const mismatch = initial.analysis.graph.review!.callChecks.find((c) => c.status === 'too-few')!;
    expect(mismatch.statement).toBe('submitOrder supplies 2 arguments; createPayment now requires 3.');
    expect(mismatch.evidence[0]!.path).toBe('src/checkout/submit.ts');
    expect(initial.graphSvg).toContain('data-component="src/api"');
    expect(initial.graphSvg).toContain('data-source-component="src/api"');
    expect(initial.graphSvg).toContain('1 caller needs an update');
    expect(initial.commentMarkdown).toContain(mismatch.statement);
    expect(updated.analysis.graph.review!.callChecks.map((c) => c.status)).toEqual(['count-matches']);
    expect(updated.commentMarkdown).toContain('submitOrder supplies 3 arguments');
    expect(updated.analysis.graph.review!.observations.some((o) => o.kind === 'state-added')).toBe(true);
  });
});
