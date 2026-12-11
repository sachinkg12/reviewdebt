import { describe, it, expect } from 'vitest';
import { renderJson, renderJsonObject } from './json.js';
import { validateReport } from '@reviewdebt/core';
import type { Report } from '@reviewdebt/core';

function baseReport(overrides: Partial<Report> = {}): Report {
  return {
    reviewDebtScore: 30,
    estimatedReviewMinutes: 18,
    admissibility: 'normal',
    topReasons: [],
    evidenceGaps: [],
    reviewerFocus: [],
    authorNextActions: [],
    checkResults: [],
    scoreBreakdown: [],
    configWarnings: [],
    ignoredPathCount: 0,
    jsonSchemaVersion: '1.0.0',
    ...overrides,
  };
}

describe('renderJson', () => {
  it('produces byte-identical output for identical input', () => {
    const a = renderJson(baseReport());
    const b = renderJson(baseReport());
    expect(a).toBe(b);
  });

  it('sorts object keys deterministically', () => {
    const out = renderJson(baseReport(), { pretty: true });
    const parsed = JSON.parse(out);
    expect(Object.keys(parsed)).toEqual([...Object.keys(parsed)].sort());
  });

  it('always includes configWarnings (possibly empty)', () => {
    const out = JSON.parse(renderJson(baseReport({ configWarnings: [] })));
    expect(out.configWarnings).toEqual([]);
  });

  it('always includes ignoredPathCount', () => {
    const out = JSON.parse(renderJson(baseReport({ ignoredPathCount: 0 })));
    expect(out.ignoredPathCount).toBe(0);
  });

  it('output validates against the schema', () => {
    const obj = renderJsonObject(baseReport());
    const r = validateReport(obj);
    expect(r.valid).toBe(true);
    expect(r.errors).toEqual([]);
  });

  it('sorts nested object keys deterministically', () => {
    const report = baseReport({
      checkResults: [
        {
          id: 'demo',
          title: 'Demo',
          severity: 'medium',
          scoreImpact: 5,
          evidence: [
            {
              kind: 'demo',
              detail: 'demo',
              meta: { zeta: 1, alpha: 2, mu: 3 },
            },
          ],
          explanation: 'x',
          reviewerAction: null,
          authorAction: null,
        },
      ],
    });
    const json = renderJson(report, { pretty: true });
    const parsed = JSON.parse(json);
    const metaKeys = Object.keys(parsed.checkResults[0].evidence[0].meta);
    expect(metaKeys).toEqual(['alpha', 'mu', 'zeta']);
  });

  it('honors the trailing-newline contract per mode', () => {
    expect(renderJson(baseReport(), { pretty: true })).toMatch(/\n$/);
    expect(renderJson(baseReport())).not.toMatch(/\n$/);
  });
});
