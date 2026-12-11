import type { ExplanationValidator, ValidationIssue } from '../ports/review.js';
import type { ChangeAnalysis, Explanation } from '../types.js';
import type { ReviewUnit } from '@reviewdebt/graph';
export class ExplanationValidators {
  constructor(private readonly validators: ExplanationValidator[] = []) {
    if (new Set(validators.map((v) => v.id)).size !== validators.length) throw new Error('Duplicate explanation validator.');
  }
  validate(explanation: Explanation, unit: ReviewUnit, analysis: ChangeAnalysis): ValidationIssue[] {
    return this.validators.flatMap((v) => v.validate(explanation, unit, analysis));
  }
}
export const criticalEvidenceValidator: ExplanationValidator = {
  id: 'critical-source-evidence',
  validate(explanation, unit, analysis) {
    if (unit.phase !== 'synthesis') return [];
    const cited = new Set([...explanation.changes.flatMap((c) => c.evidenceIds), ...(explanation.effects?.flatMap((e) => e.evidenceIds) ?? [])]);
    return (analysis.contributions?.flatMap((c) => c.findings) ?? []).filter((f) => f.severity === 'high' && f.evidenceIds.some((id) => unit.evidenceIds.includes(id)) && !f.evidenceIds.some((id) => cited.has(id)))
      .map((f) => ({ validator: 'critical-source-evidence', severity: 'warning' as const, statement: `The model explanation omitted this static finding: ${f.statement}`, evidenceIds: f.evidenceIds }));
  },
};
