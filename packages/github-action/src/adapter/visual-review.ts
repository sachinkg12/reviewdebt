import { promises as fs } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { analyzeChange, analyzeRepository, trackReviewDebt, renderReviewDebt, collectFindings, reviewAttention, renderReviewOverview, defaultReviewStrategies, renderSemanticReview, renderStaticReview, runSemanticReview } from '@reviewdebt/analysis';
import type { Analysis, ChangeAnalysis, ExplanationProvider, ReviewMetadata, SemanticReviewOptions, SemanticReviewRun, SourceLimits, StateStore } from '@reviewdebt/analysis';
import type { Report } from '@reviewdebt/core';
import { renderGraphMarkdown, renderStandaloneDocument } from '@reviewdebt/graph';
export { appendReportSection as appendVisualSection } from '@reviewdebt/reporters';
import type { ModelNotice } from './model-review.js';

export interface VisualReviewArgs {
  collectTracking?: (analysis: ChangeAnalysis) => Promise<unknown>;
  trackingEvidence?: unknown; trackingScope?: string; trackingState?: 'open' | 'closed' | 'merged';
  repositoryPath: string;
  baseSha: string;
  headSha: string;
  title: string;
  metadata: ReviewMetadata;
  report?: Report;
  repositoryUrl: string;
  runUrl?: string;
  outputJson: string;
  outputHtml: string;
  assetDirectory?: string;
  model?: ExplanationProvider;
  modelOptions?: SemanticReviewOptions;
  modelNotice?: ModelNotice;
  includeLegacy?: boolean; store?: StateStore; sourceLimits?: Partial<SourceLimits>; strategy?: string;
  decorate?: (analysis: ChangeAnalysis) => Promise<void>;
  includeGraph?: boolean; includeHtml?: boolean;
}
export async function buildVisualReview(args: VisualReviewArgs): Promise<{ analysis: ChangeAnalysis & { report?: Analysis['report'] }; markdown: string; htmlWritten: boolean; modelStatus: SemanticReviewRun['status'] | ModelNotice['status'] }> {
  const options = { store: args.store, limits: args.sourceLimits };
  const analysis = args.includeLegacy === false ? await analyzeChange(args.repositoryPath, args.baseSha, args.headSha, args.title, args.metadata.prBody, options)
    : await analyzeRepository(args.repositoryPath, args.baseSha, args.headSha, args.title, args.metadata, options);
  if (args.includeLegacy !== false && args.report) (analysis as Analysis).report = args.report;
  let modelStatus: SemanticReviewRun['status'] | ModelNotice['status'] = args.modelNotice?.status ?? 'disabled';
  let explanationMarkdown = `### LLM explanation\n\n${args.modelNotice?.reason ?? 'Model review has not run. Configure an explicit provider and model to generate a semantic explanation.'}\n\n`;
  if (args.model) {
    const strategy = defaultReviewStrategies.get(args.strategy ?? 'dependencies');
    try {
      analysis.semanticReview = await runSemanticReview(strategy.prepare(analysis), args.model, { ...args.modelOptions, planner: strategy.planner, store: args.store ?? args.modelOptions?.store });
      modelStatus = analysis.semanticReview.status;
      explanationMarkdown = renderSemanticReview(analysis.semanticReview, args.repositoryUrl);
    } catch (error) {
      modelStatus = 'unavailable'; const reason = error instanceof Error ? error.message : 'Model review could not be configured.';
      analysis.warnings.push(reason);
      explanationMarkdown = '### LLM explanation\n\nModel review is unavailable. Structural evidence was retained. Inspect the analysis limitations for configuration errors.\n\n';
    }
  }
  analysis.findingReview = collectFindings(analysis, analysis.semanticReview); analysis.attention = reviewAttention(analysis);
  let trackingEvidence=args.trackingEvidence;
  if(args.collectTracking)try{trackingEvidence=await args.collectTracking(analysis);}catch{analysis.warnings.push('Tracking evidence collection did not complete. Inputs remain unknown; no complete-zero evidence score is claimed.');}
  analysis.tracking = trackReviewDebt(analysis, { scope: args.trackingScope ?? args.repositoryUrl, state: args.trackingState, evidence: trackingEvidence });
  await args.decorate?.(analysis);
  await fs.mkdir(dirname(resolve(args.outputJson)), { recursive: true });
  await fs.writeFile(args.outputJson, JSON.stringify(analysis, null, 2) + '\n');
  let htmlWritten = false;
  // This directory belongs to the installed action, never to the proposed code.
  const assets = args.assetDirectory ?? resolve(__dirname, '../../app/web');
  if (args.includeHtml !== false) try {
    const [html, css, application] = await Promise.all(['index.html', 'style.css', 'app.js'].map((p) => fs.readFile(resolve(assets, p), 'utf8')));
    const chat = await fs.readFile(resolve(assets, 'chat.js'), 'utf8').catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return ''; throw error; });
    const optionalAsset = async (name: string) => fs.readFile(resolve(assets, name), 'utf8').catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return ''; throw error; });
    const [workspace, workspaceCss] = await Promise.all([optionalAsset('review-workspace.js'), optionalAsset('review-workspace.css')]);
    const js = chat + '\n' + workspace + '\n' + application;
    await fs.mkdir(dirname(resolve(args.outputHtml)), { recursive: true });
    await fs.writeFile(args.outputHtml, renderStandaloneDocument(analysis, { html: html!.replace('<link rel="stylesheet" href="/assets/review-workspace.css">', ''), css: css! + '\n' + workspaceCss, js: js! }));
    htmlWritten = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    // JSON and the inline graph remain available even if a distribution omitted viewer assets.
  }
  const markdown = args.includeGraph === false ? '' : renderGraphMarkdown(analysis.graph, { repositoryUrl: args.repositoryUrl, runUrl: args.runUrl,
    plannedRequests: analysis.plan.units.length, omittedPaths: analysis.plan.omittedPaths.length,
    modelReview: analysis.semanticReview?.status });
  const warnings = analysis.warnings.slice(0, 8).map((s) => `- ${s.slice(0, 300).replace(/[\r\n`<>]/g, ' ').replaceAll('@', '@\u200b')}`);
  if (analysis.warnings.length > 8) warnings.push(`- ${analysis.warnings.length - 8} additional limitations are listed in the detailed JSON report.`);
  return { analysis, markdown: explanationMarkdown + renderReviewDebt(analysis.tracking, args.repositoryUrl, analysis.trackingTrend) + renderReviewOverview(analysis) + renderStaticReview(analysis, args.repositoryUrl) + markdown + (warnings.length ? '\n**Analysis limits**\n' + warnings.join('\n') + '\n' : ''), htmlWritten, modelStatus };
}
