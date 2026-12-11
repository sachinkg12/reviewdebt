import * as core from '@actions/core';
import * as github from '@actions/github';
import { promises as fs } from 'node:fs';
import { resolve } from 'node:path';
import { Octokit } from '@octokit/rest';
import {
  scan as runEngine,
  builtinChecks,
  parseConfig,
  ConfigError,
} from '@reviewdebt/core';
import { prependReportSection, renderMarkdown, renderJson, REVIEWDEBT_MARKER } from '@reviewdebt/reporters';
import { readTrackingEvidence, readCoverageArtifact, evidenceContext, coverageEvidence, collectReviewComments, packageTrackingEvidence, TrackingHistoryRepository, FileStateStore, attachReviewHistory, GitRepository, defaultTokenCounters } from '@reviewdebt/analysis';
import type { ChangeAnalysis } from '@reviewdebt/analysis';
import { writeReviewCheck } from './adapter/check-run.js';
import { readInputs } from './inputs.js';
import { buildOctokitContext } from './adapter/octokit-context.js';
import { upsertReviewDebtComment } from './adapter/comment-upsert.js';
import { writeStepSummary } from './adapter/step-summary.js';
import { writeOutputFiles } from './adapter/artifact-writer.js';
import { applyLabels } from './adapter/labels.js';
import { appendVisualSection, buildVisualReview } from './adapter/visual-review.js';
import { resolvePullRequest, headIsCurrent } from './adapter/pr-event.js';
import { boundedComment } from './adapter/comment-body.js';
import { prepareModelReview } from './adapter/model-review.js';

/** Read immutable PR sources, persist local reports, then attempt optional GitHub writes.
 * Contextual review and the original heuristic scanner are explicitly selected modes.
 * Permission failures cannot discard artifacts. Proposed application code is never executed.
 */
export async function run(): Promise<void> {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.once('SIGINT', cancel); process.once('SIGTERM', cancel);
  try {
    // 1. Inputs.
    const inputs = readInputs();
    if (inputs.llmApiKey) core.setSecret(inputs.llmApiKey);

    const owner = github.context.repo.owner;
    const repo = github.context.repo.repo;
    const octokit = new Octokit({ auth: inputs.githubToken });
    const pull = await resolvePullRequest(octokit, owner, repo, { name: github.context.eventName,
      payload: github.context.payload, requestedNumber: inputs.prNumber });
    const prNumber = pull.number;
    const baseRef = inputs.baseRef ?? pull.base.ref;
    const headRef = inputs.headRef ?? pull.head.ref;

    // 2. Config.
    let configRaw: string | undefined;
    if (inputs.mode !== 'contextual') {
      try { configRaw = await fs.readFile(resolve(inputs.configPath), 'utf8'); }
      catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err; }
    }
    let parsed;
    try {
      parsed = parseConfig(configRaw);
    } catch (err) {
      if (err instanceof ConfigError) {
        core.setFailed(`Config invalid: ${err.message}`);
        return;
      }
      throw err;
    }

    // 3. Octokit context.
    const ctxResult = await buildOctokitContext({
      octokit,
      owner,
      repo,
      prNumber,
      baseRef,
      headRef,
    });

    // 4. Engine.
    const report = inputs.mode === 'contextual' ? undefined : runEngine({
      context: ctxResult.context,
      config: parsed.config,
      checks: builtinChecks,
      configWarnings: [...parsed.warnings, ...ctxResult.warnings],
    });

    // 5. Render.
    let markdown = report ? renderMarkdown(report) : `${REVIEWDEBT_MARKER}\n\n${REVIEWDEBT_MARKER}\n`;
    let json = report ? renderJson(report, { pretty: true }) : JSON.stringify({ mode: 'contextual', legacyStatus: 'disabled' }, null, 2);
    let contextualAnalysis: ChangeAnalysis | undefined;
    let visualStatus = inputs.mode !== 'legacy' && inputs.visual ? 'unavailable' : 'disabled';
    let modelStatus = inputs.llmProvider === 'off' ? 'disabled' : 'unavailable';
    if (inputs.mode !== 'legacy' && (inputs.visual || inputs.llmProvider !== 'off' || inputs.mode === 'contextual')) {
      const baseSha = pull.base.sha;
      const headSha = pull.head.sha;
      if (baseSha && headSha) {
        try {
          const context = ctxResult.context;
          const server = process.env['GITHUB_SERVER_URL'] ?? 'https://github.com';
          const repositoryUrl = `${server}/${owner}/${repo}`;
          const runId = process.env['GITHUB_RUN_ID'];
          const headRepository = pull.head.repo?.full_name;
          const model = prepareModelReview(inputs, { name: github.context.eventName, repository: `${owner}/${repo}`, headRepository, verifiedDispatch: github.context.eventName === 'workflow_dispatch' && inputs.prNumber === prNumber });
          modelStatus = model.notice?.status ?? 'unavailable';
          const store = inputs.persistState ? new FileStateStore(resolve(inputs.repositoryPath, inputs.stateDirectory), { maxBytes: inputs.cacheMaxBytes, maxAgeMs: inputs.cacheMaxAgeDays * 86400000 }) : undefined;
          const prices = inputs.llmInputPrice !== undefined && inputs.llmOutputPrice !== undefined ? { inputPerMillion: inputs.llmInputPrice, outputPerMillion: inputs.llmOutputPrice } : undefined;
          const tracking = store ? new TrackingHistoryRepository(store) : undefined;
          const trackingPrevious = tracking ? await tracking.get((await new GitRepository(inputs.repositoryPath).identity()).id).catch(() => { core.warning('Tracking history is unavailable or invalid; it was not reset. Pinned source analysis will continue.'); return undefined; }) : undefined;
          if (inputs.trackingEvidence && (inputs.trackingCoverage || inputs.trackingCollectReviews)) throw new Error('Choose an existing tracking envelope or automatic coverage/review collection.');
          const collectTracking = inputs.trackingCoverage || inputs.trackingCollectReviews ? async (analysis: ChangeAnalysis) => {
            const context = evidenceContext(analysis), artifacts = [];
            if (inputs.trackingCoverage) artifacts.push(coverageEvidence(context, await readCoverageArtifact(resolve(inputs.repositoryPath,inputs.trackingCoverage)), inputs.trackingCoverageComplete));
            if (inputs.trackingCollectReviews) {
              const collected = await collectReviewComments(context, {info: async () => {const {data}=await octokit.pulls.get({owner,repo,pull_number:prNumber});return {headRef:data.head.sha,author:data.user?.login??''};},comments:async(page)=>{const {data}=await octokit.pulls.listReviewComments({owner,repo,pull_number:prNumber,per_page:100,page});return data;}});
              artifacts.push(collected.artifact);
            }
            return packageTrackingEvidence(context,artifacts,inputs.trackingCoverageRoot);
          } : undefined;
          const visual = await buildVisualReview({ collectTracking, trackingState: pull.merged ? 'merged' : pull.state === 'closed' ? 'closed' : 'open', trackingScope: `github:${owner}/${repo}#${prNumber}`, trackingEvidence: inputs.trackingEvidence ? await readTrackingEvidence(resolve(inputs.repositoryPath, inputs.trackingEvidence)) : undefined, repositoryPath: inputs.repositoryPath, baseSha, headSha,
            title: context.prTitle, report, repositoryUrl, runUrl: runId ? `${repositoryUrl}/actions/runs/${runId}` : undefined,
            metadata: { commits: context.commits, prBody: context.prBody, prLabels: context.prLabels,
              prBranchName: context.prBranchName, linkedIssues: context.linkedIssues, ciChecks: context.ciChecks,
              ciOverallStatus: context.ciOverallStatus, repositoryMetadata: context.repositoryMetadata },
            outputJson: inputs.outputVisualJson, outputHtml: inputs.outputVisualHtml,
            model: model.provider, modelNotice: model.notice,
            decorate: async (analysis) => {
              contextualAnalysis = analysis;
              if (store && await headIsCurrent(octokit, owner, repo, prNumber, headSha,analysis.tracking?.state)) try {
                if (tracking && analysis.tracking && trackingPrevious) await tracking.record(analysis.tracking, trackingPrevious.generation);
                if (tracking && analysis.tracking && trackingPrevious) analysis.trackingTrend = await tracking.trend(analysis.tracking.repositoryId, analysis.tracking.scope);
                await attachReviewHistory(analysis, store, `github:${owner}/${repo}#${prNumber}`, async (previous, current) => new GitRepository(inputs.repositoryPath).mergeBase(previous, current).then((base) => base === previous).catch(() => false));
              } catch (error) { analysis.warnings.push(`PR history was not updated: ${error instanceof Error ? error.message : 'state error'}`); }
            },
            includeLegacy: inputs.mode !== 'contextual', store, strategy: inputs.strategy,
            includeGraph: inputs.visual, includeHtml: inputs.visual,
            sourceLimits: { maxFiles: inputs.maxSourceFiles, maxTotalBytes: inputs.maxSourceBytes },
            modelOptions: { signal: controller.signal, maxRequests: inputs.llmMaxRequests, budgetBytes: inputs.llmInputBytes, maxDurationMs: inputs.llmDurationSeconds * 1000,
              budget: { tokenCounter: defaultTokenCounters.create(inputs.tokenCounter), maxInputTokens: inputs.llmMaxInputTokens, maxOutputTokens: inputs.llmMaxOutputTokens, maxCostUsd: inputs.llmMaxCostUsd, prices } } });
          markdown = prependReportSection(markdown, visual.markdown);
          if (!report) json = JSON.stringify(visual.analysis, null, 2) + '\n';
          visualStatus = 'available';
          modelStatus = visual.modelStatus;
          if (visual.htmlWritten) core.setOutput('visual-html', inputs.outputVisualHtml);
          if (inputs.visual && !visual.htmlWritten) core.warning('Interactive viewer assets are unavailable; source analysis and JSON were saved.');
        } catch (error) {
          core.warning(`Component analysis unavailable: ${error instanceof Error ? error.message : 'unknown error'}`);
        }
      }
      if (visualStatus !== 'available') markdown = appendVisualSection(markdown,
        '### LLM explanation and change map\n\nSource analysis is unavailable. Check out the PR history with `fetch-depth: 0`; any enabled legacy report remains available. No model explanation was accepted.');
    }

    // 6 + 7. Outputs and step summary BEFORE any write API call. A 403 on
    // the comment endpoint must never lose the report; this ordering
    // guarantees it.
    await writeOutputFiles({
      jsonPath: inputs.outputJson,
      markdownPath: inputs.outputMarkdown,
      json,
      markdown,
    });
    await writeStepSummary(markdown);

    // 10. Step outputs (set early so they're available even if the comment
    // step is skipped or fails).
    core.setOutput('score', report ? String(report.reviewDebtScore) : '');
    core.setOutput('admissibility', report?.admissibility ?? '');
    core.setOutput('review-minutes', report ? String(report.estimatedReviewMinutes) : '');
    core.setOutput('legacy-status', report ? 'enabled' : 'disabled');
    core.setOutput('visual-status', visualStatus);
    core.setOutput('llm-status', modelStatus);
    if (visualStatus === 'available') {
      core.setOutput('visual-json', inputs.outputVisualJson);
    }

    const currentHead = await headIsCurrent(octokit, owner, repo, prNumber, pull.head.sha);
    if (!currentHead) core.warning('PR head changed or could not be verified. Local artifacts are retained; comment and label updates were skipped.');

    if (currentHead && !controller.signal.aborted && inputs.checkRun && contextualAnalysis) {
      const server = process.env['GITHUB_SERVER_URL'] ?? 'https://github.com';
      const checked = await writeReviewCheck({ octokit, owner, repo, analysis: contextualAnalysis, maxAnnotations: inputs.checkMaxAnnotations, runUrl: process.env['GITHUB_RUN_ID'] ? `${server}/${owner}/${repo}/actions/runs/${process.env['GITHUB_RUN_ID']}` : undefined });
      core.setOutput('check-status', checked.status);
    } else core.setOutput('check-status', inputs.checkRun && inputs.mode !== 'legacy' ? 'unavailable' : 'disabled');

    // 8. PR comment (best-effort).
    if (currentHead && !controller.signal.aborted && inputs.comment && inputs.commentMode !== 'off') {
      await upsertReviewDebtComment({
        octokit,
        owner,
        repo,
        prNumber,
        body: boundedComment(markdown),
        mode: inputs.commentMode, author: inputs.commentAuthor,
      });
    }

    // 9. Labels (best-effort, only when config explicitly defines them).
    if (currentHead && !controller.signal.aborted && parsed.config.labels.length > 0) {
      await applyLabels({
        octokit,
        owner,
        repo,
        prNumber,
        labels: parsed.config.labels,
      });
    }

    // 11. fail-on-score-above gate.
    if (
      inputs.failOnScoreAbove !== null &&
      report &&
      report.reviewDebtScore > inputs.failOnScoreAbove
    ) {
      core.setFailed(
        `ReviewDebt score ${report.reviewDebtScore} exceeds threshold ${inputs.failOnScoreAbove}.`,
      );
    }
  } catch (err) {
    core.setFailed(err instanceof Error ? err.message : String(err));
  } finally { process.removeListener('SIGINT', cancel); process.removeListener('SIGTERM', cancel); }
}

// Auto-run when invoked as the Action entrypoint. Skip in test mode so
// importing this module doesn't trigger the runner.
if (process.env['NODE_ENV'] !== 'test') {
  void run();
}
