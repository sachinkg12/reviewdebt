import { describe, it, expect } from 'vitest';
import { prependReportSection, renderMarkdown, REVIEWDEBT_MARKER } from './markdown.js';
import type { Report } from '@reviewdebt/core';

function baseReport(overrides: Partial<Report> = {}): Report {
  return {
    reviewDebtScore: 30,
    estimatedReviewMinutes: 18,
    admissibility: 'normal',
    topReasons: ['Source changed but no tests added', 'Lockfile changed'],
    evidenceGaps: ['Missing test evidence'],
    reviewerFocus: ['Check auth-related changes', 'Verify lockfile diff'],
    authorNextActions: ['Add tests for changed behavior', 'Explain dependency change'],
    checkResults: [],
    scoreBreakdown: [
      { id: 'missing-tests', title: 'Missing tests', rawImpact: 12, appliedImpact: 12, capped: false, severity: 'medium' },
      { id: 'dependency', title: 'Dependency', rawImpact: 5, appliedImpact: 5, capped: false, severity: 'low' },
    ],
    configWarnings: [],
    ignoredPathCount: 0,
    jsonSchemaVersion: '1.0.0',
    ...overrides,
  };
}

describe('renderMarkdown', () => {
  it('puts the semantic explanation before heuristics while retaining one updatable comment', () => {
    const md = prependReportSection(renderMarkdown(baseReport()), '### LLM explanation\n\nBehavior and evidence.');
    expect(md.indexOf('### LLM explanation')).toBeLessThan(md.indexOf('**ReviewDebt:'));
    expect(md.match(/<!-- reviewdebt-report -->/g)).toHaveLength(2);
    expect(md.trim().split('\n').at(-1)).toBe(REVIEWDEBT_MARKER);
  });
  it('places the marker on line 1 and the last non-empty line', () => {
    const md = renderMarkdown(baseReport());
    const lines = md.split('\n');
    expect(lines[0]).toBe(REVIEWDEBT_MARKER);
    const nonEmpty = lines.filter((l) => l.length > 0);
    expect(nonEmpty[nonEmpty.length - 1]).toBe(REVIEWDEBT_MARKER);
  });

  it('omits the Configuration notes section when configWarnings is empty', () => {
    const md = renderMarkdown(baseReport({ configWarnings: [] }));
    expect(md).not.toContain('Configuration notes');
  });

  it('includes Configuration notes when warnings are present', () => {
    const md = renderMarkdown(
      baseReport({ configWarnings: [{ kind: 'unknown-key', message: 'foo', path: 'foo' }] }),
    );
    expect(md).toContain('Configuration notes');
    expect(md).toContain('unknown-key');
  });

  it('omits the Ignored paths line when count is 0', () => {
    const md = renderMarkdown(baseReport({ ignoredPathCount: 0 }));
    expect(md).not.toMatch(/Ignored paths/);
  });

  it('includes the Ignored paths line when count > 0', () => {
    const md = renderMarkdown(baseReport({ ignoredPathCount: 3 }));
    expect(md).toContain('Ignored paths: 3');
  });

  it('renders the band label for each admissibility', () => {
    expect(renderMarkdown(baseReport({ admissibility: 'low' }))).toContain('Low review burden');
    expect(renderMarkdown(baseReport({ admissibility: 'normal' }))).toContain('Normal review');
    expect(renderMarkdown(baseReport({ admissibility: 'needs-evidence' }))).toContain('Needs evidence');
    expect(renderMarkdown(baseReport({ admissibility: 'high' }))).toContain('High review burden');
  });

  it('is deterministic for identical input', () => {
    const md1 = renderMarkdown(baseReport());
    const md2 = renderMarkdown(baseReport());
    expect(md1).toBe(md2);
  });
});
