/** Compatibility adapter for the original scanner. New review applications use analyzeChange/createProject. */
import { resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
import { builtinChecks, parseConfig, scan } from '@reviewdebt/core';
import type { PullRequestContext } from '@reviewdebt/core';
import type { ComponentRule } from '@reviewdebt/graph';
import type { Analysis } from './types.js';
import { analyzeChange } from './application/bootstrap.js';
import type { CreateProjectOptions } from './application/bootstrap.js';
import { GitRepository } from './adapters/git/repository.js';
export { git, resolveCommit } from './adapters/git/repository.js';
export { parseChanges } from './adapters/git/changes.js';
export type ReviewMetadata = Partial<Pick<PullRequestContext, 'commits' | 'prBody' | 'prLabels' | 'prBranchName' | 'linkedIssues' | 'ciChecks' | 'ciOverallStatus' | 'repositoryMetadata'>>;
export async function analyzeRepository(repo: string, baseRef: string, headRef: string, title = '', metadata?: ReviewMetadata, options: CreateProjectOptions = {}): Promise<Analysis> {
  const source = new GitRepository(resolve(repo));
  const analysis = await analyzeChange(repo, baseRef, headRef, title, metadata?.prBody ?? '', options);
  const base = analysis.graph.baseRef, head = analysis.graph.headRef;
  const changedFiles = await source.changes(base, head);
  const parsed = parseConfig(await source.read(base, '.reviewdebt.yml'));
  const context: Omit<PullRequestContext, 'ignoredPathCount'> = { baseRef: base, headRef: head, changedFiles,
    fileDiffs: changedFiles.map((f) => ({ path: f.path, patch: analysis.files.find((s) => s.path === f.path)?.patch ?? '', isBinary: f.isBinary })),
    commits: [], prTitle: title, prBody: '', prLabels: [], prBranchName: headRef, linkedIssues: [], ciChecks: [], ciOverallStatus: 'unavailable', repositoryMetadata: {}, ...metadata };
  return { ...analysis, report: scan({ context, config: parsed.config, checks: builtinChecks, configWarnings: parsed.warnings }),
    warnings: [...analysis.warnings, ...(!metadata ? ['PR metadata and CI execution are unavailable in this local adapter.'] : []),
      'The legacy review-burden score and review-minute estimate are heuristics, not behavioral risk probabilities.'] };
}
export async function readComponentRules(path: string): Promise<ComponentRule[]> {
  const data = JSON.parse(await readFile(path, 'utf8'));
  if (!Array.isArray(data.components)) throw new Error('Expected a components array.');
  return data.components;
}
