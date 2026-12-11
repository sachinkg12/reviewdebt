import type { Severity } from './severity.js';
import type { PullRequestContext } from './context.js';
import type { ReviewDebtConfig } from './config.js';

export interface EvidenceItem {
  kind: string;
  detail: string;
  path?: string;
  meta?: Record<string, string | number | boolean>;
}

export interface CheckResult {
  id: string;
  title: string;
  severity: Severity;
  scoreImpact: number;
  evidence: EvidenceItem[];
  explanation: string;
  reviewerAction: string | null;
  authorAction: string | null;
}

export interface Check {
  id: string;
  title: string;
  run(ctx: PullRequestContext, cfg: ReviewDebtConfig): CheckResult | null;
}
