import type { ReviewUnit } from '@reviewdebt/graph';
import type { ChangeAnalysis, Explanation } from '../types.js';

export interface ModelInvocation { signal?: AbortSignal; maxOutputTokens?: number; timeoutMs?: number }
export interface ReviewPlanner {
  readonly id: string; readonly version: string;
  plan(analysis: ChangeAnalysis, budgetBytes: number): import('@reviewdebt/graph').ReviewPlan;
}
export interface ReviewScheduler {
  readonly id: string;
  order(units: ReviewUnit[], analysis: ChangeAnalysis): ReviewUnit[];
}
export interface ValidationIssue { validator: string; severity: 'error' | 'warning'; statement: string; evidenceIds?: string[] }
export interface ExplanationValidator {
  readonly id: string;
  validate(explanation: Explanation, unit: ReviewUnit, analysis: ChangeAnalysis): ValidationIssue[];
}
export interface TokenCounter { readonly id: string; count(text: string): number; readonly exact: boolean }
