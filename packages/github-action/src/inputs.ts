import * as core from '@actions/core';
import { defaultProviderRegistry, defaultReviewStrategies, defaultTokenCounters } from '@reviewdebt/analysis';

export type CommentMode = 'upsert' | 'append' | 'off';

export interface ActionInputs {
  trackingEvidence?: string; trackingCoverage?: string; trackingCoverageComplete:boolean; trackingCollectReviews:boolean; trackingCoverageRoot?:string;
  mode: 'legacy' | 'contextual' | 'both';
  prNumber?: number;
  checkRun: boolean; checkMaxAnnotations: number; tokenCounter: string; cacheMaxBytes: number; cacheMaxAgeDays: number;
  githubToken: string;
  baseRef: string | null;
  headRef: string | null;
  failOnScoreAbove: number | null;
  comment: boolean;
  commentAuthor: string;
  commentMode: CommentMode;
  configPath: string;
  outputJson: string;
  outputMarkdown: string;
  visual: boolean;
  repositoryPath: string;
  outputVisualJson: string;
  outputVisualHtml: string;
  llmProvider: string;
  llmModel: string;
  llmApiKey: string;
  llmEndpoint: string;
  llmMaxRequests: number;
  llmInputBytes: number;
  persistState: boolean; stateDirectory: string; strategy: string;
  maxSourceFiles: number; maxSourceBytes: number;
  llmMaxInputTokens?: number; llmMaxOutputTokens: number; llmMaxCostUsd?: number;
  llmInputPrice?: number; llmOutputPrice?: number; llmDurationSeconds: number;
}

const TRUE_VALUES = new Set(['true', '1', 'yes', 'on']);
const FALSE_VALUES = new Set(['false', '0', 'no', 'off']);

function bool(name: string, defaultValue: boolean): boolean {
  const raw = (core.getInput(name) || '').trim().toLowerCase();
  if (!raw) return defaultValue;
  if (TRUE_VALUES.has(raw)) return true;
  if (FALSE_VALUES.has(raw)) return false;
  return defaultValue;
}

function optionalString(name: string): string | null {
  const raw = (core.getInput(name) || '').trim();
  return raw === '' ? null : raw;
}

function parseFailOnScoreAbove(raw: string): number | null {
  if (raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > 100) {
    throw new Error(`Invalid fail-on-score-above: ${raw} (must be 0..100)`);
  }
  return n;
}

function parseCommentMode(raw: string, defaultMode: CommentMode): CommentMode {
  const v = raw || defaultMode;
  if (v !== 'upsert' && v !== 'append' && v !== 'off') {
    throw new Error(`Invalid comment-mode: ${v}`);
  }
  return v;
}

export function readInputs(): ActionInputs {
  const failRaw = (core.getInput('fail-on-score-above') || '').trim();
  const commentModeRaw = (core.getInput('comment-mode') || '').trim();
  const llmProvider = (core.getInput('llm-provider') || 'off').trim();
  if (llmProvider !== 'off' && !defaultProviderRegistry.has(llmProvider)) throw new Error(`Unknown llm-provider: ${llmProvider}`);
  const mode = core.getInput('mode') || 'both';
  if (!['legacy', 'contextual', 'both'].includes(mode)) throw new Error('mode must be legacy, contextual, or both.');
  if (mode === 'legacy' && llmProvider !== 'off') throw new Error('Model review requires contextual or both mode.');
  if (mode === 'contextual' && failRaw) throw new Error('fail-on-score-above requires legacy or both mode.');
  const strategy = core.getInput('review-strategy') || 'dependencies'; defaultReviewStrategies.get(strategy);
  const optionalNumber = (name: string) => {
    const raw = core.getInput(name); if (!raw) return undefined;
    const value = Number(raw); if (!Number.isFinite(value) || value < 0) throw new Error(`${name} must be finite and nonnegative.`); return value;
  };
  const limit = (name: string, fallback: number, min: number, max: number) => {
    const n = Number(core.getInput(name) || fallback);
    if (!Number.isSafeInteger(n) || n < min || n > max) throw new Error(`${name} must be an integer between ${min} and ${max}.`);
    return n;
  };

  const prRaw = core.getInput('pr-number');
  const prNumber = prRaw ? limit('pr-number', 1, 1, Number.MAX_SAFE_INTEGER) : undefined;
  const inputPrice = optionalNumber('llm-input-price'), outputPrice = optionalNumber('llm-output-price'), maxCost = optionalNumber('llm-max-cost-usd');
  if ((inputPrice === undefined) !== (outputPrice === undefined)) throw new Error('Specify both llm-input-price and llm-output-price.');
  if (maxCost !== undefined && inputPrice === undefined) throw new Error('llm-max-cost-usd requires explicit input and output prices.');
  const maxInputTokens = core.getInput('llm-max-input-tokens') ? limit('llm-max-input-tokens', 1, 1, Number.MAX_SAFE_INTEGER) : undefined;
  return {
    checkRun: bool('check-run', true), checkMaxAnnotations: limit('check-max-annotations', 200, 0, 1000),
    tokenCounter: (() => { const name = core.getInput('token-counter') || 'bytes'; if (!defaultTokenCounters.list().includes(name)) throw new Error('Unknown token-counter.'); return name; })(),
    cacheMaxBytes: limit('cache-max-bytes', 512000000, 0, Number.MAX_SAFE_INTEGER), cacheMaxAgeDays: limit('cache-max-age-days', 30, 0, 36500),
    trackingCoverage: core.getInput('tracking-coverage') || undefined, trackingCoverageRoot: core.getInput('tracking-coverage-root') || undefined, trackingCoverageComplete: bool('tracking-coverage-complete',false), trackingCollectReviews: bool('tracking-collect-reviews',false),
    prNumber, trackingEvidence: core.getInput('tracking-evidence') || undefined,
    mode: mode as ActionInputs['mode'],
    githubToken: core.getInput('github-token', { required: true }),
    baseRef: optionalString('base-ref'),
    headRef: optionalString('head-ref'),
    failOnScoreAbove: parseFailOnScoreAbove(failRaw),
    comment: bool('comment', true), commentAuthor: core.getInput('comment-author') || 'github-actions[bot]',
    commentMode: parseCommentMode(commentModeRaw, 'upsert'),
    configPath: core.getInput('config-path') || '.reviewdebt.yml',
    outputJson: core.getInput('output-json') || 'reviewdebt.json',
    outputMarkdown: core.getInput('output-markdown') || 'reviewdebt.md',
    visual: bool('visual', true),
    repositoryPath: core.getInput('repository-path') || '.',
    outputVisualJson: core.getInput('output-visual-json') || 'reviewdebt-analysis.json',
    outputVisualHtml: core.getInput('output-visual-html') || 'reviewdebt-visual.html',
    llmProvider: llmProvider as ActionInputs['llmProvider'],
    llmModel: (core.getInput('llm-model') || '').trim(),
    llmApiKey: core.getInput('llm-api-key') || '',
    llmEndpoint: (core.getInput('llm-endpoint') || '').trim(),
    llmMaxRequests: limit('llm-max-requests', 12, 2, 1000),
    llmInputBytes: limit('llm-input-bytes', 32000, 12000, 1000000),
    persistState: bool('persist-state', true), stateDirectory: core.getInput('state-directory') || '.reviewdebt-cache', strategy,
    maxSourceFiles: limit('max-source-files', 20000, 1, 1000000), maxSourceBytes: limit('max-source-bytes', 128000000, 1, 1000000000),
    llmMaxInputTokens: maxInputTokens, llmMaxOutputTokens: limit('llm-max-output-tokens', 2000, 16, 32000),
    llmMaxCostUsd: maxCost, llmInputPrice: inputPrice, llmOutputPrice: outputPrice,
    llmDurationSeconds: limit('llm-duration-seconds', 1200, 1, 86400),
  };
}
