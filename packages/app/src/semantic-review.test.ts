import { describe, expect, it, vi } from 'vitest';
import { renderSemanticReview, runSemanticReview, validateExplanation } from '@reviewdebt/analysis';
import type { Explanation, ExplanationProvider } from '@reviewdebt/analysis';
import type { ReviewUnit } from '@reviewdebt/graph';
import { demoAnalysis } from './demo.js';

// Scripted test transport, never presented as a live model or an accuracy evaluation.
function answer(u: ReviewUnit, long = false): Explanation {
  const code = u.evidenceIds.find((id) => id.startsWith('check:')) ?? u.evidenceIds.find((id) => !id.startsWith('pr:'))!;
  return { provider: 'test-model', summary: u.phase === 'synthesis' ? 'One consolidated interpretation of changed behavior.' : 'An interpretation of this excerpt.',
    intent: { statement: 'Author proposes a lookup and authorization.', basis: 'author-stated', evidenceIds: ['pr:title'] },
    changes: [{ statement: long && u.phase !== 'synthesis' ? 'Changed source. '.repeat(120) : 'The payment interface requires a user.', evidenceIds: [code] }],
    effects: [{ statement: 'A caller missing that input may fail on the authorization path.', evidenceIds: [code], assumption: 'The call executes without supplying the required user.', validation: 'Typecheck and test the caller and authorization path.' }],
    questions: ['Should repeated identifiers return an earlier payment?'], unknowns: ['External consumers and test execution are unknown.'] };
}
describe('semantic review orchestration', () => {
  it('sends author intent and source relationships, then asks the model for one PR explanation', async () => {
    const explain = vi.fn(async (u: ReviewUnit) => answer(u));
    const result = await runSemanticReview(demoAnalysis(), { id: 'test-model', explain });
    expect(result.status).toBe('complete');
    expect(result.coverage.completed).toBe(result.coverage.planned);
    expect(result.coverage.synthesisRequests).toBe(1);
    expect(result.explanation!.summary).toBe('One consolidated interpretation of changed behavior.');
    expect(result.explanation!.effects![0]!.validation).toContain('Typecheck');
    const payloads = explain.mock.calls.map(([u]) => JSON.parse(u.payload));
    expect(JSON.stringify(payloads)).toContain('submitOrder supplies 2 arguments');
    expect(JSON.stringify(payloads)).toContain('require a user at the API boundary');
    expect(explain.mock.calls.at(-1)![0].phase).toBe('synthesis');
    expect(explain.mock.calls.at(-1)![0].inputBytes).toBeLessThanOrEqual(32000);
  });
  it('includes synthesis in the request cap and declares partial coverage', async () => {
    const explain = vi.fn(async (u: ReviewUnit) => answer(u));
    const result = await runSemanticReview(demoAnalysis(), { id: 'test-model', explain }, { maxRequests: 2 });
    expect(explain).toHaveBeenCalledTimes(2);
    expect(result.status).toBe('partial');
    expect(result.coverage.pending).toBeGreaterThan(0);
    const input = JSON.parse(explain.mock.calls.at(-1)![0].payload);
    expect(input.scope.reviewed).toBe(1); expect(input.scope.pending).toBeGreaterThan(0);
    expect(renderSemanticReview(result)).toContain('Partial model review');
    expect(result.units.filter((u) => u.phase !== 'synthesis' && u.status === 'accepted')).toHaveLength(1);
    expect(result.units.some((u) => u.status === 'pending' && u.paths.length > 0)).toBe(true);
  });
  it('retains failed requests without treating them as reviewed', async () => {
    const explain = vi.fn(async (u: ReviewUnit) => answer(u));
    explain.mockRejectedValueOnce(new Error('HTTP 429'));
    const result = await runSemanticReview(demoAnalysis(), { id: 'test-model', explain });
    expect(result.status).toBe('partial'); expect(result.coverage.pending).toBe(1);
    expect(result.failures[0]!.reason).toBe('HTTP 429');
  });
  it('rejects fabricated effect references and effects justified only by the PR title', () => {
    const u = demoAnalysis().plan.units[0]!;
    for (const evidenceIds of [['fabricated'], ['pr:title']]) {
      const unit = { ...u, evidenceIds: [...u.evidenceIds, 'pr:title'] };
      const output = answer(unit); output.effects![0]!.evidenceIds = evidenceIds;
      expect(() => validateExplanation(JSON.stringify(output), unit, 'test')).toThrow('effect');
    }
  });
  it('does not label old-style chunk output as a consolidated semantic explanation', async () => {
    const explain = async (u: ReviewUnit) => { const output = answer(u); delete output.effects; delete output.intent; return output; };
    const result = await runSemanticReview(demoAnalysis(), { id: 'test-model', explain });
    expect(result.status).toBe('partial'); expect(result.explanation).toBeUndefined();
    expect(result.failures.at(-1)!.reason).toContain('omitted the requested intent');
  });
  it('reuses identical cached requests and invalidates them on a changed revision', async () => {
    const explain = vi.fn(async (u: ReviewUnit) => answer(u)), cache = new Map<string, Explanation>();
    const provider: ExplanationProvider = { id: 'test-model', explain };
    const first = await runSemanticReview(demoAnalysis(), provider, { cache });
    const count = explain.mock.calls.length;
    const second = await runSemanticReview(demoAnalysis(), provider, { cache });
    expect(explain.mock.calls.length).toBe(count); expect(second.coverage.cachedResults).toBeGreaterThan(0);
    expect(second.status).toBe(first.status);
    await runSemanticReview(demoAnalysis('followup'), provider, { cache });
    expect(explain.mock.calls.length).toBeGreaterThan(count);
  });
  it('bounds hierarchical synthesis inputs and records incomplete work when needed', async () => {
    const explain = vi.fn(async (u: ReviewUnit) => answer(u, true));
    const result = await runSemanticReview(demoAnalysis(), { id: 'test-model', explain }, { budgetBytes: 12000, maxRequests: 20 });
    expect(explain.mock.calls.length).toBeLessThanOrEqual(20);
    expect(explain.mock.calls.every(([u]) => Buffer.byteLength(u.payload) <= 12000)).toBe(true);
    expect(result.coverage.synthesisRequests).toBeGreaterThan(1);
  });
  it('renders source links, hypotheses, and validation while escaping model markup and mentions', async () => {
    const run = await runSemanticReview(demoAnalysis(), { id: 'test-model', explain: async (u) => answer(u) });
    run.explanation!.summary = '<img src=x> @everyone [click](https://evil.invalid)';
    const md = renderSemanticReview(run, 'https://github.com/o/r');
    expect(md).toContain('Possible effects — model hypotheses'); expect(md).toContain('Assumption:'); expect(md).toContain('Validation:');
    expect(md).toContain('/blob/demo-head/'); expect(md).not.toContain('@everyone'); expect(md).not.toContain('<img');
    expect(md).toContain('/blob/demo-base/src/api/payments.ts#L2');
    expect(md).not.toContain('[click](');
  });
});
