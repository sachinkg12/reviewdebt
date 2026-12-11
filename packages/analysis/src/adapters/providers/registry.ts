import type { ExplanationProvider, ProviderStatus } from '../../explain.js';
import { assertReviewRequestSharing, sourceSharingFromEnvironment, type SourceSharingPolicy } from '../../domain/source-policy.js';
export interface ProviderConfig { sourceSharingPolicy?: SourceSharingPolicy; id: string; model: string; apiKey?: string; endpoint?: string; maxOutputTokens?: number; timeoutMs?: number; command?: { executable: string; args: string[] } }
export interface ProviderFactory {
  readonly id: string; readonly label: string;
  fromEnvironment(env: NodeJS.ProcessEnv): ProviderConfig;
  status(config: ProviderConfig): ProviderStatus;
  create(config: ProviderConfig, request?: typeof fetch): ExplanationProvider;
}
export class ProviderRegistry {
  private readonly factories = new Map<string, ProviderFactory>();
  constructor(factories: ProviderFactory[] = []) { for (const factory of factories) this.register(factory); }
  register(factory: ProviderFactory): this {
    if (!factory.id || this.factories.has(factory.id)) throw new Error(`Duplicate or empty model provider: ${factory.id}`);
    this.factories.set(factory.id, factory); return this;
  }
  has(id: string): boolean { return this.factories.has(id); }
  list(): ProviderFactory[] { return [...this.factories.values()]; }
  create(config: ProviderConfig, request?: typeof fetch): ExplanationProvider {
    const factory = this.factories.get(config.id); if (!factory) throw new Error(`Unknown model provider: ${config.id}`);
    const status = factory.status(config); if (!status.ready) throw new Error(status.detail);
    const provider=factory.create(config,request); return { ...provider, sourceSharingPolicy: config.sourceSharingPolicy, async explain(unit, invocation) { assertReviewRequestSharing(unit,config.sourceSharingPolicy); return provider.explain(unit,invocation); } };
  }
  fromEnvironment(id: string, env: NodeJS.ProcessEnv, request?: typeof fetch): ExplanationProvider {
    const factory = this.factories.get(id); if (!factory) throw new Error(`Unknown model provider: ${id}`);
    return this.create({ ...factory.fromEnvironment(env), sourceSharingPolicy: sourceSharingFromEnvironment(env) }, request);
  }
}
