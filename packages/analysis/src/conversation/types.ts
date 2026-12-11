import type { BudgetUsage, ModelPrices } from '../domain/budget.js';
import type { ChangeAnalysis } from '../types.js';

export interface ConversationBinding { targetKind?: 'comparison'|'snapshot'|'history'; targetDigest?:string; repositoryId: string; scope: string; baseRef: string; headRef: string; targetRef?: string }
export type ContextMode = 'selected' | 'related' | 'pr';
export type ContextAttachment =
  | { kind: 'file' | 'selection'; path: string; side: 'before' | 'after'; startLine?: number; endLine?: number; startColumn?: number; endColumn?: number; expectedText?: string }
  | { kind: 'text'; name: string; text: string }
  | { kind: 'quote'; turnId: string; text: string };
export interface ConversationSource {
  id: string; label: string; origin: 'repository' | 'supplied' | 'answer' | 'analysis'; text: string;
  path?: string; ref?: string; side?: 'before' | 'after'; startLine: number; endLine: number;
  startColumn?: number; endColumn?: number; complete: boolean; sharingPolicy?: string; suppliedName?: string;
}
export interface ConversationCitation { sourceId: string; startLine: number; endLine: number }
export interface ConversationAnswer { answer: string; citations: ConversationCitation[]; unknowns: string[]; usage?: { inputTokens: number; outputTokens: number } }
export interface ConversationMessage { role: 'user' | 'assistant'; content: string }
export interface ConversationRequest { instructions: string; messages: ConversationMessage[]; sources: ConversationSource[]; phase: 'source' | 'synthesis' }
export interface ConversationProvider {
  readonly id: string; readonly destination: string;
  answer(request: ConversationRequest, invocation: { signal: AbortSignal; maxOutputTokens: number; timeoutMs: number }): Promise<ConversationAnswer>;
}
export interface ConversationProviderStatus { id: string; label: string; ready: boolean; detail: string; destination: string }
export interface ConversationLimits {
  inputBytes: number; maxRequests: number; outputTokens: number; durationMs: number;
  maxInputTokens?: number; maxCostUsd?: number; prices?: ModelPrices; tokenCounter?: string;
}
export interface ConversationTurn {
  id: string; question: string; mode: ContextMode; attachments: ContextAttachment[];
  status: 'complete' | 'failed' | 'cancelled'; answer?: ConversationAnswer;
  sources: ConversationSource[]; warnings: string[]; accounting: BudgetUsage;
  failure?: string; createdAt: string;
}
export interface ReviewConversation {
  version: 1; id: string; revision: number; binding: ConversationBinding;
  provider: string; destination: string; title: string; turns: ConversationTurn[];
  createdAt: string; expiresAt: string; retention: 'session' | 'remember';
  pending?: { id: string; expiresAt: string };
}
export interface PrepareConversationInput {
  question: string; mode?: ContextMode; attachments?: ContextAttachment[]; limits?: Partial<ConversationLimits>;
}
export interface ConversationPreview {
  id: string; conversationId: string; revision: number; binding: ConversationBinding;
  provider: string; destination: string; question: string; mode: ContextMode;
  sources: ConversationSource[]; history: ConversationMessage[]; instructions: string;
  warnings: string[]; sourceRequests: number; maximumRequests: number;
  inputBytes: number; limits: ConversationLimits; expiresAt: string;
  sourcePayloads: string[];
}
export interface ConversationProgress { stage: 'source' | 'synthesis' | 'done'; completed: number; total: number; status: string }
export interface ConversationSourceReader { read(analysis: ChangeAnalysis, path: string, side: 'before' | 'after'): Promise<{ text: string; complete: boolean } | undefined> }
export interface ConversationPolicy {
  allowedProviders?: string[]; deniedPaths?: string[]; maxAttachmentBytes: number; maxTotalAttachmentBytes: number;
  maxAttachments: number; maxTurns: number; allowRemember: boolean;
}
export const defaultConversationLimits: ConversationLimits = { inputBytes: 24000, maxRequests: 12, outputTokens: 1500, durationMs: 180000 };
