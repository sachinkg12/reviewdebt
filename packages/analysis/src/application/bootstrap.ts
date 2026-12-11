import { basename, resolve } from 'node:path';
import { defaultSourcePolicy, GitRepository } from '../adapters/git/repository.js';
import { AnalysisPlugins } from '../domain/plugins.js';
import type { AnalysisPlugin } from '../domain/plugins.js';
import { sourceCompatibilityPlugin } from '../plugins/source.js';
import { behaviorPlugin } from '../plugins/behavior.js';
import { graphqlPlugin, protobufPlugin } from '../plugins/schemas.js';
import { boundaryPlugin } from '../plugins/boundaries.js';
import { openApiPlugin } from '../plugins/openapi.js';
import { dependencyPlanner } from '../planning/dependency.js';
import { ReviewProject } from './project.js';
import type { ProjectOptions } from './project.js';
import type { SourcePolicy, RepositorySource } from '../ports/repository.js';
import { typeScriptParser, languageParsers, languageImportResolver, defaultImportResolvers } from '@reviewdebt/graph';
import type { SourceParser } from '@reviewdebt/graph';

export interface CreateProjectOptions extends Partial<Omit<ProjectOptions, 'source' | 'plugins'>> { source?: RepositorySource; plugins?: AnalysisPlugin[]; sourcePolicy?: SourcePolicy; additionalPlugins?: AnalysisPlugin[]; additionalParsers?: SourceParser[] }
/** Composition root: add trusted adapters here or supply a registry from your host application. */
export function createProject(repo: string, options: CreateProjectOptions = {}): ReviewProject {
  const parsers = [...(options.parsers ?? [typeScriptParser, ...languageParsers]), ...(options.additionalParsers ?? [])];
  if (new Set(parsers.map((p) => p.id)).size !== parsers.length) throw new Error('Source parser IDs must be unique.');
  const policy = options.sourcePolicy ?? { ...defaultSourcePolicy, include: (path: string) => defaultSourcePolicy.include(path) || parsers.some((p) => p.supports(path)) };
  return new ReviewProject({ source: options.source ?? new GitRepository(repo, policy), planner: options.planner ?? dependencyPlanner,
    plugins: new AnalysisPlugins([...(options.plugins ?? [sourceCompatibilityPlugin, openApiPlugin, boundaryPlugin, graphqlPlugin, protobufPlugin, behaviorPlugin]), ...(options.additionalPlugins ?? [])]), store: options.store, limits: options.limits, components: options.components, parsers, importResolvers: options.importResolvers ?? [...defaultImportResolvers, languageImportResolver] });
}
export async function analyzeChange(repo: string, base: string, head: string, title = '', description = '', options: CreateProjectOptions = {}) {
  const result = await createProject(repo, options).analyze(base, head, title, description);
  return { ...result, repository: basename(resolve(repo)) };
}
