import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Report } from '@reviewdebt/core';
import { appendVisualSection, buildVisualReview } from './visual-review.js';
import { renderMarkdown } from '@reviewdebt/reporters';
import type { ReviewUnit } from '@reviewdebt/graph';

describe('visual Action report', () => {
  it('reads pinned Git snapshots and writes both reports before any PR publication', async () => {
    const dir = await fs.mkdtemp(join(tmpdir(), 'reviewdebt-visual-action-'));
    const git = (...args: string[]) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd: dir, encoding: 'utf8' }).trim();
    try {
      git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid');
      await fs.mkdir(join(dir, 'src/api'), { recursive: true });
      await fs.mkdir(join(dir, 'src/client'), { recursive: true });
      await fs.writeFile(join(dir, 'src/api/a.ts'), 'export const a=1;');
      await fs.writeFile(join(dir, 'src/client/b.ts'), "import { a } from '../api/a'; export const b=a;");
      git('add', '.'); git('commit', '-qm', 'base'); const base = git('rev-parse', 'HEAD');
      await fs.writeFile(join(dir, 'src/api/a.ts'), 'export const a=2;');
      git('add', '.'); git('commit', '-qm', 'head'); const head = git('rev-parse', 'HEAD');
      const report: Report = { reviewDebtScore: 0, estimatedReviewMinutes: 5, admissibility: 'low', topReasons: [], evidenceGaps: [],
        reviewerFocus: [], authorNextActions: [], checkResults: [], scoreBreakdown: [], configWarnings: [], ignoredPathCount: 0, jsonSchemaVersion: '1.0.0' };
      const result = await buildVisualReview({ repositoryPath: dir, baseSha: base, headSha: head, title: 'Change a', report,
        metadata: { ciOverallStatus: 'unavailable' }, repositoryUrl: 'https://github.com/o/r', runUrl: 'https://github.com/o/r/actions/runs/1',
        outputJson: join(dir, 'analysis.json'), outputHtml: join(dir, 'report.html'),
        assetDirectory: fileURLToPath(new URL('../../../app/web/', import.meta.url)) });
      expect(result.htmlWritten).toBe(true);
      expect(result.analysis.tracking?.counts.addedSourceLines).toBe(1);
      expect(result.analysis.tracking?.score.value).toBeNull();
      expect(result.markdown).toContain('Review debt tracking');
      expect(result.markdown).toContain('possible range 0–100');
      expect(JSON.parse(await fs.readFile(join(dir, 'analysis.json'), 'utf8')).graph.headRef).toBe(head);
      expect(await fs.readFile(join(dir, 'report.html'), 'utf8')).toContain('window.__REVIEWDEBT__=');
      const comment = appendVisualSection(renderMarkdown(report), result.markdown);
      expect(comment).toContain('```mermaid'); expect(comment).toContain(`/blob/${head}/src/api/a.ts#L1`);
      expect(comment.trim().split('\n')[0]).toBe('<!-- reviewdebt-report -->');
      expect(comment.trim().split('\n').at(-1)).toBe('<!-- reviewdebt-report -->');
      expect(comment).toContain('model review has not run');
      const model = { id: 'test-model', async explain(u: ReviewUnit) {
        const id = u.evidenceIds.find((id) => id.startsWith('file:'))!;
        return { provider: 'test-model', summary: u.phase === 'synthesis' ? 'The API now returns a different constant to its importer.' : 'The exported constant changed.',
          intent: { statement: 'Change a.', basis: 'author-stated' as const, evidenceIds: ['pr:title'] },
          changes: [{ statement: 'The exported constant changes from 1 to 2.', evidenceIds: [id] }],
          effects: [{ statement: 'The importer may observe the new value.', evidenceIds: [id], assumption: 'The importer reads this export.', validation: 'Check the importer expectations.' }], questions: [], unknowns: ['Runtime use is not observed.'] };
      } };
      const semantic = await buildVisualReview({ repositoryPath: dir, baseSha: base, headSha: head, title: 'Change a', report,
        metadata: { ciOverallStatus: 'unavailable' }, repositoryUrl: 'https://github.com/o/r',
        outputJson: join(dir, 'semantic.json'), outputHtml: join(dir, 'semantic.html'), model,
        assetDirectory: fileURLToPath(new URL('../../../app/web/', import.meta.url)) });
      expect(semantic.modelStatus).toBe('complete');
      expect(semantic.markdown.indexOf('### LLM explanation')).toBeLessThan(semantic.markdown.indexOf('### Change map'));
      expect(semantic.markdown).toContain('The API now returns a different constant');
      expect(semantic.markdown).toContain('Possible effects'); expect(semantic.markdown).not.toContain('model review has not run');
      const saved = JSON.parse(await fs.readFile(join(dir, 'semantic.json'), 'utf8'));
      expect(saved.semanticReview.coverage.completed).toBe(saved.semanticReview.coverage.planned);
      expect(await fs.readFile(join(dir, 'semantic.html'), 'utf8')).toContain('The API now returns a different constant');
    } finally { await fs.rm(dir, { recursive: true, force: true }); }
  });
});
