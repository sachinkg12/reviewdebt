import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import type { Command } from 'commander';
import { FileStateStore, defaultTokenCounters } from '@reviewdebt/analysis';
import type { SemanticReviewOptions } from '@reviewdebt/analysis';
export interface CommonOptions { repositoryId?: string; repo: string; base: string; head: string; title: string; description?: string; scope?: string; cacheMaxBytes?: string; cacheMaxAgeDays?: string; demo?: boolean; stateDir: string; cache: boolean; maxSourceFiles: string; maxSourceBytes: string }
export interface ModelOptions extends CommonOptions { provider: string; strategy: string; maxRequests: string; inputBytes: string; outputTokens: string; tokenCounter?: string; maxInputTokens?: string; maxCost?: string; inputPrice?: string; outputPrice?: string; duration: string; out: string }
export function repositoryOptions(command: Command): Command {
  return command.option('--repo <path>', 'Git repository', process.cwd()).option('--base <revision>', 'Base revision', 'HEAD^').option('--head <revision>', 'Head revision', 'HEAD')
    .option('--title <title>', 'Author-supplied change title', '').option('--description <text>', 'Author-supplied reason for the change', '').option('--demo', 'Use the explicitly synthetic payment fixture')
    .option('--repository-id <identity>', 'Explicit logical identity for deliberately mapped local checkouts').option('--scope <identity>', 'Optional stable PR/branch identity for finding history').option('--cache-max-bytes <number>', 'Automatic state byte limit; history is protected', '512000000').option('--cache-max-age-days <number>', 'Automatic cache retention age', '30').option('--state-dir <path>', 'Local durable source/index/model state directory', '.reviewdebt-cache').option('--no-cache', 'Disable persistent state')
    .option('--max-source-files <number>', 'Eligible source paths per revision', '20000').option('--max-source-bytes <number>', 'Total source bytes per revision', '128000000');
}
export function modelOptions(command: Command): Command {
  return command.option('--strategy <strategy>', 'Registered review strategy', 'dependencies').option('--max-requests <number>', 'New calls including retries and synthesis', '12')
    .option('--input-bytes <number>', 'Evidence input bytes per request', '32000').option('--output-tokens <number>', 'Maximum output tokens per attempt', '2000')
    .option('--token-counter <id>', 'bytes, cl100k_base or o200k_base; choose the correct encoding explicitly', 'bytes').option('--max-input-tokens <number>', 'Optional full-prompt token-counter limit').option('--max-cost <usd>', 'Optional estimated cost cap; requires explicit prices')
    .option('--input-price <usd>', 'USD per million input tokens').option('--output-price <usd>', 'USD per million output tokens')
    .option('--duration <seconds>', 'Total review duration', '1200');
}
export function projectOptions(options: CommonOptions) {
  return { logicalRepository: options.repositoryId, store: options.cache ? new FileStateStore(resolve(options.repo, options.stateDir), { maxBytes: Number(options.cacheMaxBytes ?? 512000000), maxAgeMs: Number(options.cacheMaxAgeDays ?? 30) * 86400000 }) : undefined,
    limits: { maxFiles: Number(options.maxSourceFiles), maxTotalBytes: Number(options.maxSourceBytes) } };
}
export function executionOptions(options: ModelOptions, signal?: AbortSignal): SemanticReviewOptions {
  if ((options.inputPrice === undefined) !== (options.outputPrice === undefined)) throw new Error('Specify both input and output prices.');
  return { maxRequests: Number(options.maxRequests), budgetBytes: Number(options.inputBytes), maxDurationMs: Number(options.duration) * 1000, signal,
    store: projectOptions(options).store, budget: { tokenCounter: defaultTokenCounters.create(options.tokenCounter ?? 'bytes'), maxOutputTokens: Number(options.outputTokens), maxInputTokens: options.maxInputTokens === undefined ? undefined : Number(options.maxInputTokens),
      maxCostUsd: options.maxCost === undefined ? undefined : Number(options.maxCost), prices: options.inputPrice === undefined ? undefined : { inputPerMillion: Number(options.inputPrice), outputPerMillion: Number(options.outputPrice) } } };
}
export async function writeArtifact(path: string, content: string): Promise<string> { const absolute = resolve(path); await mkdir(dirname(absolute), { recursive: true }); await writeFile(absolute, content); return absolute; }
