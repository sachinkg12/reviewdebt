import { describe, it, expect } from 'vitest';
import {
  scan,
  defaultConfig,
  builtinChecks,
  validateReport,
} from '@reviewdebt/core';
import { renderMarkdown, REVIEWDEBT_MARKER, renderJsonObject } from '@reviewdebt/reporters';
import { allScenarios } from '../index.js';

describe('All fixture scenarios — end-to-end integration', () => {
  for (const s of allScenarios) {
    describe(s.id, () => {
      const report = scan({
        context: s.context,
        config: defaultConfig(),
        checks: builtinChecks,
      });

      it('score falls within expected range', () => {
        expect(report.reviewDebtScore).toBeGreaterThanOrEqual(s.expectedFindings.scoreRange[0]);
        expect(report.reviewDebtScore).toBeLessThanOrEqual(s.expectedFindings.scoreRange[1]);
      });

      it('lands in expected admissibility band', () => {
        expect(report.admissibility).toBe(s.expectedFindings.scoreBand);
      });

      it('fires expected checks (subset; extras allowed)', () => {
        const firingIds = new Set(report.checkResults.map((r) => r.id));
        for (const id of s.expectedFindings.firingChecks) {
          expect(firingIds.has(id), `expected ${id} to fire for ${s.id}`).toBe(true);
        }
      });

      it('JSON output validates against the published schema', () => {
        const obj = renderJsonObject(report);
        const r = validateReport(obj);
        expect(r.valid, `schema errors for ${s.id}: ${r.errors.join('; ')}`).toBe(true);
      });

      it('Markdown output has the marker on line 1 and as the last non-empty line', () => {
        const md = renderMarkdown(report);
        const lines = md.split('\n');
        expect(lines[0]).toBe(REVIEWDEBT_MARKER);
        const nonEmpty = lines.filter((l) => l.length > 0);
        expect(nonEmpty[nonEmpty.length - 1]).toBe(REVIEWDEBT_MARKER);
      });

      it('Markdown output is byte-stable across two renders (determinism)', () => {
        const a = renderMarkdown(report);
        const b = renderMarkdown(report);
        expect(a).toBe(b);
      });
    });
  }
});
