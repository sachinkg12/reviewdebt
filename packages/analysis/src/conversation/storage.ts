import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { StateStore } from '../ports/storage.js';
import type { ReviewConversation, ConversationBinding } from './types.js';
import { sourceDigest } from './policy.js';

/** Encryption is an adapter; keys come only from trusted host configuration. */
export class EncryptedConversationStore implements StateStore {
  private readonly key: Buffer;
  constructor(private readonly inner: StateStore, keyBase64: string) {
    this.key = Buffer.from(keyBase64, 'base64');
    if (this.key.length !== 32 || this.key.toString('base64') !== keyBase64) throw new Error('Conversation persistence requires an explicit 32-byte base64 encryption key.');
    if (!inner.update) throw new Error('Conversation persistence requires atomic state transitions.');
  }
  private encrypt(value: unknown, namespace: string, key: string) {
    const nonce = randomBytes(12), cipher = createCipheriv('aes-256-gcm', this.key, nonce); cipher.setAAD(Buffer.from(namespace + ':' + key));
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
    return { version: 1, nonce: nonce.toString('base64'), tag: cipher.getAuthTag().toString('base64'), ciphertext: ciphertext.toString('base64') };
  }
  private decrypt<T>(value: unknown, namespace: string, key: string): T | undefined {
    if (value === undefined) return undefined;
    try {
      const v = value as { version: number; nonce: string; tag: string; ciphertext: string };
      if (v.version !== 1 || typeof v.ciphertext !== 'string') throw new Error();
      const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(v.nonce, 'base64')); decipher.setAAD(Buffer.from(namespace + ':' + key)); decipher.setAuthTag(Buffer.from(v.tag, 'base64'));
      return JSON.parse(Buffer.concat([decipher.update(Buffer.from(v.ciphertext, 'base64')), decipher.final()]).toString('utf8')) as T;
    } catch { throw new Error('Encrypted conversation state could not be authenticated. It was not reset.'); }
  }
  async get<T>(namespace: string, key: string): Promise<T | undefined> { return this.decrypt(await this.inner.get(namespace, key), namespace, key); }
  async put<T>(namespace: string, key: string, value: T): Promise<void> { await this.inner.put(namespace, key, this.encrypt(value, namespace, key)); }
  async delete(namespace: string, key: string): Promise<void> { await this.inner.delete(namespace, key); }
  async update<T>(namespace: string, key: string, change: (previous: T | undefined) => T): Promise<T> {
    const value = await this.inner.update!(namespace, key, (previous) => this.encrypt(change(this.decrypt<T>(previous, namespace, key)), namespace, key));
    return this.decrypt<T>(value, namespace, key)!;
  }
}
export class ConversationRepository {
  private readonly session = new Map<string, ReviewConversation>();
  constructor(private readonly durable?: EncryptedConversationStore, private readonly now = () => Date.now()) {}
  get canRemember(): boolean { return !!this.durable; }
  private key(binding: ConversationBinding): string { return sourceDigest({ repository: binding.repositoryId, scope: binding.scope }); }
  private validate(value: unknown): ReviewConversation[] {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.some((t) => t?.version !== 1 || typeof t.id !== 'string' || !Array.isArray(t.turns) || !Number.isSafeInteger(t.revision) || !t.binding || !Number.isFinite(Date.parse(t.expiresAt)))) throw new Error('Conversation state is invalid; it was not reset.');
    return value as ReviewConversation[];
  }
  async list(binding: ConversationBinding): Promise<ReviewConversation[]> {
    const stored = this.validate(await this.durable?.get('conversations', this.key(binding)));
    for (const [id, value] of this.session) if (Date.parse(value.expiresAt) <= this.now()) this.session.delete(id);
    if (stored.some((t) => Date.parse(t.expiresAt) <= this.now())) await this.durable!.update<ReviewConversation[]>('conversations', this.key(binding), (previous) => this.validate(previous).filter((t) => Date.parse(t.expiresAt) > this.now()));
    const all = [...stored, ...this.session.values()].filter((t) => t.binding.repositoryId === binding.repositoryId && t.binding.scope === binding.scope && Date.parse(t.expiresAt) > this.now());
    return structuredClone([...new Map(all.map((t) => [t.id, t])).values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
  }
  async get(binding: ConversationBinding, id: string): Promise<ReviewConversation> {
    const thread = (await this.list(binding)).find((t) => t.id === id); if (!thread) throw new Error('Conversation is missing, expired or belongs to another review scope.'); return thread;
  }
  async create(thread: ReviewConversation): Promise<void> {
    if (thread.retention === 'session') { if (this.session.size >= 20) throw new Error('Too many session conversations; delete one first.'); this.session.set(thread.id, structuredClone(thread)); const expiry = setTimeout(() => this.session.delete(thread.id), Math.max(1, Date.parse(thread.expiresAt) - this.now())); expiry.unref(); return; }
    if (!this.durable) throw new Error('Remembering conversations requires configured encrypted storage.');
    await this.durable.update<ReviewConversation[]>('conversations', this.key(thread.binding), (previous) => {
      const all = this.validate(previous).filter((t) => Date.parse(t.expiresAt) > this.now()); if (all.length >= 50) throw new Error('Stored conversation limit reached; delete an older thread first.'); return [...all, thread];
    });
  }
  async update(binding: ConversationBinding, id: string, expectedRevision: number, change: (thread: ReviewConversation) => ReviewConversation): Promise<ReviewConversation> {
    const mutate = (thread: ReviewConversation) => { if (thread.revision !== expectedRevision) throw new Error('Conversation changed; prepare the question again.'); const next = change(structuredClone(thread)); next.revision++; return next; };
    const memory = this.session.get(id);
    if (memory && memory.binding.repositoryId === binding.repositoryId && memory.binding.scope === binding.scope && Date.parse(memory.expiresAt) > this.now()) { const next = mutate(memory); this.session.set(id, next); return structuredClone(next); }
    if (!this.durable) throw new Error('Conversation is unavailable.');
    let updated!: ReviewConversation;
    await this.durable.update<ReviewConversation[]>('conversations', this.key(binding), (previous) => this.validate(previous).map((t) => { if (t.id !== id) return t; if (Date.parse(t.expiresAt) <= this.now()) throw new Error('Conversation expired.'); updated = mutate(t); return updated; }));
    if (!updated) throw new Error('Conversation is unavailable.'); return structuredClone(updated);
  }
  async delete(binding: ConversationBinding, id: string): Promise<void> {
    const memory = this.session.get(id); if (memory && memory.binding.repositoryId === binding.repositoryId && memory.binding.scope === binding.scope) this.session.delete(id);
    if (this.durable) await this.durable.update<ReviewConversation[]>('conversations', this.key(binding), (previous) => this.validate(previous).filter((t) => t.id !== id && Date.parse(t.expiresAt) > this.now()));
  }
}
