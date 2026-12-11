import { ConversationService, ConversationRepository, EncryptedConversationStore, FileStateStore, GitRepository, defaultConversationProviders, conversationBinding, conversationSourcePath, assertConversationSourcePath, RevisionMismatchError, sourceSharingFromEnvironment } from '@reviewdebt/analysis';
import type { ChangeAnalysis, StateStore, ConversationProvider, ConversationProviderStatus, ConversationSourceReader, ConversationPolicy, PrepareConversationInput, ConversationContextRetriever } from '@reviewdebt/analysis';
import { resolve } from 'node:path';

export interface ConversationDependencies {
  conversationProvider?: (id: string) => ConversationProvider;
  conversationProviders?: () => ConversationProviderStatus[];
  conversationRepository?: ConversationRepository;
  conversationReader?: ConversationSourceReader;
  conversationRetriever?: ConversationContextRetriever;
  conversationPolicy?: Partial<ConversationPolicy>;
  environment?: NodeJS.ProcessEnv;
  assertCurrentRevision?: (analysis: ChangeAnalysis) => Promise<void>;
}
export function encryptedState(repo: string, env: NodeJS.ProcessEnv): StateStore | undefined {
  if (!env.REVIEWDEBT_CHAT_STATE_KEY) return undefined;
  return new EncryptedConversationStore(new FileStateStore(resolve(repo, '.reviewdebt-private')), env.REVIEWDEBT_CHAT_STATE_KEY);
}
export class ConversationController {
  readonly service: ConversationService;
  private readonly operations = new Map<string, (data: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>>();
  private readonly statuses: () => ConversationProviderStatus[];
  constructor(repo: string, private readonly analysis: (id: string) => ChangeAnalysis | undefined, private readonly scope: (a: ChangeAnalysis) => string, deps: ConversationDependencies = {}) {
    const env = deps.environment ?? process.env;
    const durable = env.REVIEWDEBT_CHAT_STATE_KEY ? new EncryptedConversationStore(new FileStateStore(resolve(repo, '.reviewdebt-private')), env.REVIEWDEBT_CHAT_STATE_KEY) : undefined;
    const parseList = (name: string) => { if (!env[name]) return undefined; const value = JSON.parse(env[name]!); if (!Array.isArray(value) || value.some((s) => typeof s !== 'string' || !s.trim())) throw new Error(`${name} must be a JSON string array.`); return value as string[]; };
    const policy = { allowedProviders: parseList('REVIEWDEBT_CHAT_ALLOWED_PROVIDERS'), deniedPaths: sourceSharingFromEnvironment(env).deniedPaths, allowRemember: env.REVIEWDEBT_CHAT_ALLOW_REMEMBER !== 'false', ...deps.conversationPolicy };
    const reader: ConversationSourceReader = deps.conversationReader ?? { async read(a, path, side) {
      if (a.demo) { const text = a.files.find((f) => (side === 'before' ? f.previousPath ?? f.path : f.path) === path)?.[side]; return text === undefined ? undefined : { text, complete: true }; }
      const ref = side === 'before' ? a.graph.baseRef : a.graph.headRef; if (!/^[a-f0-9]{40,64}$/.test(ref)) throw new Error('Only pinned commit source can be read.');
      const text = await new GitRepository(repo).read(ref, path); return text === undefined ? undefined : { text, complete: true };
    } };
    this.statuses = deps.conversationProviders ?? (() => defaultConversationProviders.statuses(env).map((p) => policy.allowedProviders && !policy.allowedProviders.includes(p.id) ? { ...p, ready: false, detail: 'Excluded by trusted policy.' } : p));
    this.service = new ConversationService(deps.conversationRepository ?? new ConversationRepository(durable), deps.conversationProvider ?? ((id) => defaultConversationProviders.create(id, env)), reader, policy, undefined, deps.conversationRetriever);
    const withAnalysis = (data: Record<string, unknown>) => { const a = this.analysis(String(data.analysisId)); if (!a) throw new Error('Analysis expired. Load the same committed comparison again.'); return a; };
    const thread = async (data: Record<string, unknown>) => { const a = withAnalysis(data), t = await this.service.repository.get(conversationBinding(a, this.scope(a)), String(data.conversationId)); return { a, t }; };
    this.operations.set('config', async () => ({ providers: this.statuses(), canRemember: this.service.repository.canRemember && this.service.policy.allowRemember, defaultRetention: 'session', analysisStorage: env.REVIEWDEBT_PERSIST_ANALYSIS === 'true' ? 'encrypted' : 'session', limits: { maxAttachmentBytes: this.service.policy.maxAttachmentBytes, maxSuppliedBytes: 256000, maxAttachments: this.service.policy.maxAttachments }, disclosure: 'Opening chat, adding context and preparing a preview make no model request. Send transmits the displayed context to the chosen destination. Session data disappears when the process exits or the thread expires; closing the pane alone does not delete it.' }));
    this.operations.set('list', async (data) => { const a = withAnalysis(data),binding=conversationBinding(a,this.scope(a)); return (await this.service.repository.list(binding)).map((t) => ({ ...t, turns: undefined, outdated: t.binding.baseRef !== a.graph.baseRef || t.binding.headRef !== a.graph.headRef || t.binding.targetRef !== a.comparisonBaseRef || t.binding.targetKind!==binding.targetKind || t.binding.targetDigest!==binding.targetDigest })); });
    this.operations.set('create', async (data) => { const a = withAnalysis(data); return this.service.create(a, this.scope(a), String(data.provider), { remember: data.remember === true, retentionDays: data.retentionDays === undefined ? undefined : Number(data.retentionDays) }); });
    const withRevisionStatus = async (a: ChangeAnalysis, value: Awaited<ReturnType<typeof this.service.repository.get>>) => {
      const binding=conversationBinding(a,this.scope(a));
      if (value.binding.baseRef !== a.graph.baseRef || value.binding.headRef !== a.graph.headRef || value.binding.targetRef !== a.comparisonBaseRef || value.binding.targetKind!==binding.targetKind || value.binding.targetDigest!==binding.targetDigest) return { ...value, sourceStatus: { state: 'outdated', message: 'This conversation is pinned to an earlier revision or history window. Read/export it or select the current target and start a new thread.' } };
      try { await deps.assertCurrentRevision?.(a); return { ...value, sourceStatus: { state: 'current', message: 'Source identity matched at the last check; this does not establish answer correctness.' } }; }
      catch (error) { return { ...value, sourceStatus: { state: error instanceof RevisionMismatchError ? 'outdated' : 'unverified', message: error instanceof RevisionMismatchError ? 'A new PR head/base arrived. This answer remains pinned to the earlier source; load the current PR before asking more.' : 'The current PR head could not be checked after this operation. The answer remains pinned; refresh before further questions.' } }; }
    };
    this.operations.set('get', async (data) => { const {a,t}=await thread(data); return withRevisionStatus(a,t); });
    this.operations.set('source', async (data) => { const a = withAnalysis(data), side = data.side; let path = String(data.path); assertConversationSourcePath(path, this.service.policy); if (side !== 'before' && side !== 'after') throw new Error('Choose a source revision.'); path = conversationSourcePath(a, path, side); assertConversationSourcePath(path, this.service.policy); const source = await reader.read(a, path, side); if (!source || Buffer.byteLength(source.text) > this.service.policy.maxAttachmentBytes) throw new Error('This source is unavailable or exceeds the display bound.'); return { ...source, path, side, ref: side === 'before' ? a.graph.baseRef : a.graph.headRef }; });
    this.operations.set('prepare', async (data) => { const a = withAnalysis(data); await deps.assertCurrentRevision?.(a); return this.service.prepare(a, this.scope(a), String(data.conversationId), { question: data.question, attachments: data.attachments, mode: data.mode, limits: data.limits } as PrepareConversationInput); });
    this.operations.set('send', async (data, signal) => { const a = withAnalysis(data); await deps.assertCurrentRevision?.(a); const result=await this.service.send(a, this.scope(a), String(data.previewId), data.consent === true, signal); return withRevisionStatus(a,result); });
    this.operations.set('progress', async (data) => { const { t } = await thread(data); return this.service.getProgress(t.id); });
    this.operations.set('cancel', async (data) => { const { t } = await thread(data); return { cancelled: this.service.cancel(t.id) }; });
    this.operations.set('delete', async (data) => { const { a, t } = await thread(data); await this.service.delete(a, this.scope(a), t.id); return { deleted: true, note: 'Deleted local thread and pending previews. Exported reports and model-provider records are separate copies.' }; });
  }
  async dispatch(operation: string, data: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> { const handler = this.operations.get(operation); if (!handler) throw new Error('Unsupported conversation operation.'); return handler(data, signal); }
}
