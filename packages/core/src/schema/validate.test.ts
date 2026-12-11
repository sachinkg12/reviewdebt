import { describe, it, expect } from 'vitest';
import { REPORT_SCHEMA, validateReport } from './index.js';

describe('validateReport', () => {
  it('accepts a minimal valid Report', () => {
    const report = {
      reviewDebtScore: 0,
      estimatedReviewMinutes: 5,
      admissibility: 'low',
      topReasons: [],
      evidenceGaps: [],
      reviewerFocus: [],
      authorNextActions: [],
      checkResults: [],
      scoreBreakdown: [],
      configWarnings: [],
      ignoredPathCount: 0,
      jsonSchemaVersion: '1.0.0',
    };
    const r = validateReport(report);
    expect(r.valid).toBe(true);
    expect(r.errors).toEqual([]);
  });

  it('rejects a report with score above 100', () => {
    const report = {
      reviewDebtScore: 150,
      estimatedReviewMinutes: 5,
      admissibility: 'high',
      topReasons: [],
      evidenceGaps: [],
      reviewerFocus: [],
      authorNextActions: [],
      checkResults: [],
      scoreBreakdown: [],
      configWarnings: [],
      ignoredPathCount: 0,
      jsonSchemaVersion: '1.0.0',
    };
    const r = validateReport(report);
    expect(r.valid).toBe(false);
    expect(r.errors.join(' ')).toMatch(/100/);
  });

  it('rejects a report with unknown admissibility', () => {
    const report = {
      reviewDebtScore: 10,
      estimatedReviewMinutes: 5,
      admissibility: 'bogus',
      topReasons: [],
      evidenceGaps: [],
      reviewerFocus: [],
      authorNextActions: [],
      checkResults: [],
      scoreBreakdown: [],
      configWarnings: [],
      ignoredPathCount: 0,
      jsonSchemaVersion: '1.0.0',
    };
    expect(validateReport(report).valid).toBe(false);
  });

  it('schema constant is non-empty', () => {
    expect(REPORT_SCHEMA.$id).toContain('reviewdebt-report-1.0.0');
  });
});
