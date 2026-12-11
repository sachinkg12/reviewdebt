export interface CheckConfig {
  enabled: boolean;
  scoreCap?: number;
}

export interface ScoringThresholds {
  baseMinutes: number;
  minutesPerFile: number;
  minutesPerLine: number;
  minutesPerRiskCategory: number;
  minutesForMissingTests: number;
  minutesPerContradictedClaim: number;
  minutesPerDependencyManifest: number;
  minutesForPublicApi: number;
  minutesForCiFailed: number;
  minutesForCiPendingOrMissing: number;
}

export interface ReviewDebtConfig {
  thresholds: ScoringThresholds;
  riskPaths: string[];
  testPathPatterns: string[];
  generatedFilePatterns: string[];
  ignorePaths: string[];
  advisoryOnly: boolean;
  failOnScoreAbove: number | null;
  commentMode: 'upsert' | 'append' | 'off';
  labels: string[];
  customClaimPatterns: string[];
  checks: Record<string, CheckConfig>;
}
