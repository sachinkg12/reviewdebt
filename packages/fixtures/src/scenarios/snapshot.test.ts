import { describe, it, expect } from 'vitest';
import { scan, defaultConfig, builtinChecks } from '@reviewdebt/core';
import { renderMarkdown } from '@reviewdebt/reporters';
import { allScenarios } from '../index.js';

describe('Markdown snapshots — all fixture scenarios', () => {
  for (const s of allScenarios) {
    it(`${s.id} matches snapshot`, () => {
      const report = scan({
        context: s.context,
        config: defaultConfig(),
        checks: builtinChecks,
      });
      expect(renderMarkdown(report)).toMatchSnapshot();
    });
  }
});
