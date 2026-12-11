import type { Severity } from './severity.js';
import type { CheckResult } from './check.js';

export type Admissibility = 'low' | 'normal' | 'needs-evidence' | 'high';

export interface ScoreBreakdownEntry {
  id: string;
  title: string;
  rawImpact: number;
  appliedImpact: number;
  capped: boolean;
  severity: Severity;
}

export type ConfigWarningKind = 'unknown-check-id' | 'unknown-key';

export interface ConfigWarning {
  kind: ConfigWarningKind;
  message: string;
  path?: string;
}

export interface Report {
  reviewDebtScore: number;
  estimatedReviewMinutes: number;
  admissibility: Admissibility;
  topReasons: string[];
  evidenceGaps: string[];
  reviewerFocus: string[];
  authorNextActions: string[];
  checkResults: CheckResult[];
  scoreBreakdown: ScoreBreakdownEntry[];
  configWarnings: ConfigWarning[];
  ignoredPathCount: number;
  jsonSchemaVersion: '1.0.0';
}
