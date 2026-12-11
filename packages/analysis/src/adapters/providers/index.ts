import { ProviderRegistry } from './registry.js';
import type { ProviderConfig } from './registry.js';
import { openAiProvider } from './openai.js';
import { anthropicProvider } from './anthropic.js';
import { commandProvider } from './command.js';
import { compatibleProvider } from './compatible.js';
export const defaultProviderRegistry = new ProviderRegistry([compatibleProvider, openAiProvider, anthropicProvider, commandProvider]);
export function makeProvider(id: string, env: NodeJS.ProcessEnv = process.env, request?: typeof fetch) { return defaultProviderRegistry.fromEnvironment(id, env, request); }
export function makeConfiguredProvider(config: ProviderConfig, registry = defaultProviderRegistry, request?: typeof fetch) { return registry.create(config, request); }
export function providerStatus(env: NodeJS.ProcessEnv = process.env) {
  return [...defaultProviderRegistry.list().map((factory) => factory.status(factory.fromEnvironment(env))),
    { id: 'copilot', label: 'Copilot / other assistant', ready: false, detail: 'Export a bounded prompt. Native Copilot execution is not implemented.' }];
}
export { ProviderRegistry } from './registry.js';
export type { ProviderFactory, ProviderConfig } from './registry.js';
export { ProviderRequestError } from './http.js';
