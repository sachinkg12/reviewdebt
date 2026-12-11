import { createHash } from 'node:crypto';
import type { ConversationPolicy, ConversationBinding } from './types.js';
import type { ChangeAnalysis } from '../types.js';
export const defaultConversationPolicy: ConversationPolicy = {
  maxAttachmentBytes: 1000000, maxTotalAttachmentBytes: 2000000, maxAttachments: 20,
  maxTurns: 50, allowRemember: true,
};
export function conversationBinding(analysis: ChangeAnalysis, scope: string): ConversationBinding {
  if (!scope.trim() || scope.length > 300) throw new Error('A bounded nonempty conversation scope is required.');
  return { targetKind: analysis.target?.kind, ...(analysis.target?.kind==='history'?{targetDigest:sourceDigest(analysis.target)}:{}), repositoryId: analysis.repositoryId ?? analysis.repository, scope, baseRef: analysis.graph.baseRef, headRef: analysis.graph.headRef, ...(analysis.comparisonBaseRef ? { targetRef: analysis.comparisonBaseRef } : {}) };
}
export function bindingKey(binding: ConversationBinding): string { return createHash('sha256').update(JSON.stringify(binding)).digest('hex'); }
export function conversationSourcePath(analysis: ChangeAnalysis, path: string, side: 'before' | 'after'): string { return side === 'before' ? analysis.files.find((f) => f.path === path)?.previousPath ?? path : path; }
export { assertShareableSourcePath as assertPath, assertNoKnownCredentials } from '../domain/source-policy.js';
export function assertText(text: string, maxBytes: number): void {
  if (typeof text !== 'string' || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text) || text.startsWith('%PDF-') || Buffer.byteLength(text) > maxBytes || !Buffer.from(text).toString('utf8').includes(text)) throw new Error('Attachment must be bounded UTF-8 text without binary content.');
}
export function sourceDigest(value: unknown): string { return createHash('sha256').update(JSON.stringify(value)).digest('hex'); }
