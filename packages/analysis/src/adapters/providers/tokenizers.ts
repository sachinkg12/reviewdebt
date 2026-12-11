import { Tiktoken } from 'js-tiktoken/lite';
import cl100k from 'js-tiktoken/ranks/cl100k_base';
import o200k from 'js-tiktoken/ranks/o200k_base';
import type { TokenCounter } from '../../ports/review.js';
import { byteTokenCounter } from '../../domain/budget.js';
export interface TokenCounterFactory { id: string; create(): TokenCounter }
export class TokenCounters {
  private readonly entries = new Map<string, TokenCounterFactory>();
  constructor(entries: TokenCounterFactory[] = []) { for (const entry of entries) this.register(entry); }
  register(entry: TokenCounterFactory): this { if (!entry.id || this.entries.has(entry.id)) throw new Error('Duplicate or empty token-counter ID.'); this.entries.set(entry.id, entry); return this; }
  create(id: string): TokenCounter { const entry = this.entries.get(id); if (!entry) throw new Error(`Unknown token counter: ${id}`); return entry.create(); }
  list(): string[] { return [...this.entries.keys()]; }
}
const encoding = (id: string, ranks: ConstructorParameters<typeof Tiktoken>[0]): TokenCounterFactory => ({ id, create() {
  const encoder = new Tiktoken(ranks); return { id: `tiktoken:${id}`, exact: true, count: (text) => encoder.encode(text, [], []).length };
} });
export const defaultTokenCounters = new TokenCounters([{ id: 'bytes', create: () => byteTokenCounter }, encoding('cl100k_base', cl100k), encoding('o200k_base', o200k)]);
