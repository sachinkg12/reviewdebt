import type { Command } from 'commander';
import { analyzeChange, attachReviewHistory, GitRepository, collectFindings, reviewAttention, defaultReviewStrategies, makeProvider, renderSemanticReview, renderStaticReview, renderReviewOverview, runSemanticReview } from '@reviewdebt/analysis';
import { demoAnalysis } from '../demo.js';
import { renderStandalone } from '../server.js';
import type { ModelOptions, CommonOptions } from './common.js';
import { repositoryOptions, modelOptions, projectOptions, executionOptions, writeArtifact } from './common.js';
export function registerReviewCommands(program: Command): void {
  repositoryOptions(program.command('analyze').description('Index a committed change and run source/contract plugins without a model.'))
    .option('--out <path>', 'Analysis JSON output', 'reviewdebt-analysis.json').option('--html <path>', 'Optional self-contained viewer output')
    .action(async (options: CommonOptions & { out: string; html?: string }) => {
      const analysis = options.demo ? demoAnalysis() : await analyzeChange(options.repo, options.base, options.head, options.title, options.description ?? '', projectOptions(options));
      const store = projectOptions(options).store; if (options.scope && store) await attachReviewHistory(analysis, store, options.scope, async (a, b) => new GitRepository(options.repo).mergeBase(a, b).then((base) => base === a));
      const path = await writeArtifact(options.out, JSON.stringify(analysis, null, 2) + '\n');
      if (options.html) await writeArtifact(options.html, await renderStandalone(analysis));
      console.log(path);
    });
  modelOptions(repositoryOptions(program.command('review').description('Generate one contextual review with durable state and explicit budgets.')))
    .requiredOption('--provider <provider>', 'Registered model provider; model/credentials are read from environment')
    .option('--out <path>', 'Markdown output; full JSON is saved beside it', 'reviewdebt-llm.md').option('--html <path>', 'Optional interactive review artifact')
    .action(async (options: ModelOptions & { html?: string }) => {
      const strategy = defaultReviewStrategies.get(options.strategy), provider = makeProvider(options.provider);
      const analysis = options.demo ? demoAnalysis() : await analyzeChange(options.repo, options.base, options.head, options.title, options.description ?? '', projectOptions(options));
      const controller = new AbortController(), stop = () => controller.abort(); process.once('SIGINT', stop); process.once('SIGTERM', stop);
      try {
        analysis.semanticReview = await runSemanticReview(strategy.prepare(analysis), provider, { ...executionOptions(options, controller.signal), planner: strategy.planner });
        analysis.findingReview = collectFindings(analysis, analysis.semanticReview); analysis.attention = reviewAttention(analysis);
        const store = projectOptions(options).store; if (options.scope && store) await attachReviewHistory(analysis, store, options.scope, async (a, b) => new GitRepository(options.repo).mergeBase(a, b).then((base) => base === a));
        const path = await writeArtifact(options.out, renderSemanticReview(analysis.semanticReview) + renderReviewOverview(analysis) + renderStaticReview(analysis));
        await writeArtifact(path + '.json', JSON.stringify(analysis, null, 2) + '\n');
        if (options.html) await writeArtifact(options.html, await renderStandalone(analysis));
        console.log(`${analysis.semanticReview.status}: ${path}`); if (analysis.semanticReview.status === 'unavailable') process.exitCode = 1;
      } finally { process.off('SIGINT', stop); process.off('SIGTERM', stop); }
    });
}
