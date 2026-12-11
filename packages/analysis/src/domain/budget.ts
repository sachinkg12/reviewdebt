import type { TokenCounter } from '../ports/review.js';

export interface ModelPrices { inputPerMillion: number; outputPerMillion: number }
export interface ReviewBudget {
  maxRequests: number; inputBytes: number; maxInputTokens?: number;
  maxOutputTokens: number; maxCostUsd?: number; prices?: ModelPrices;
  tokenCounter?: TokenCounter;
}
export interface BudgetUsage {
  requests: number; estimatedInputTokens: number; reservedOutputTokens: number;
  reportedInputTokens: number; reportedOutputTokens: number; requestsWithUsage: number;
  reservedCostUsd?: number; reportedCostUsd?: number;
  tokenCounter: string; exactInputCount: boolean; stopReason?: string;
}
/** Deliberately conservative default. A model-specific exact tokenizer can replace it. */
export const byteTokenCounter: TokenCounter = { id: 'utf8-byte-upper-estimate', exact: false, count: (text) => Buffer.byteLength(text) };
export class ModelBudget {
  readonly usage: BudgetUsage;
  readonly counter: TokenCounter;
  constructor(readonly limits: ReviewBudget) {
    this.counter = limits.tokenCounter ?? byteTokenCounter;
    for (const [name, value] of Object.entries({ maxRequests: limits.maxRequests, inputBytes: limits.inputBytes, maxOutputTokens: limits.maxOutputTokens, ...(limits.maxInputTokens === undefined ? {} : { maxInputTokens: limits.maxInputTokens }) })) {
      if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${name} must be a positive safe integer.`);
    }
    if (limits.maxCostUsd !== undefined && (!limits.prices || !Number.isFinite(limits.maxCostUsd) || limits.maxCostUsd < 0)) throw new Error('A dollar budget requires nonnegative explicit input/output prices.');
    if (limits.prices && [limits.prices.inputPerMillion, limits.prices.outputPerMillion].some((n) => !Number.isFinite(n) || n < 0)) throw new Error('Model prices must be finite and nonnegative.');
    this.usage = { requests: 0, estimatedInputTokens: 0, reservedOutputTokens: 0, reportedInputTokens: 0, reportedOutputTokens: 0,
      requestsWithUsage: 0, tokenCounter: this.counter.id, exactInputCount: this.counter.exact,
      ...(limits.prices ? { reservedCostUsd: 0, reportedCostUsd: 0 } : {}) };
  }
  reserve(prompt: string): boolean {
    const input = this.counter.count(prompt);
    if (!Number.isSafeInteger(input) || input < 0) throw new Error('Tokenizer returned an invalid count.');
    let reason: string | undefined;
    const cost = this.limits.prices ? (input * this.limits.prices.inputPerMillion + this.limits.maxOutputTokens * this.limits.prices.outputPerMillion) / 1e6 : 0;
    if (this.usage.requests >= this.limits.maxRequests) reason = 'Request budget exhausted.';
    else if (this.limits.maxInputTokens !== undefined && input > this.limits.maxInputTokens) reason = 'Prompt exceeds the configured input-token estimate.';
    else if (this.limits.maxCostUsd !== undefined && (this.usage.reservedCostUsd ?? 0) + cost > this.limits.maxCostUsd) reason = 'Configured estimated dollar budget exhausted.';
    if (reason) { this.usage.stopReason = reason; return false; }
    this.usage.requests++; this.usage.estimatedInputTokens += input; this.usage.reservedOutputTokens += this.limits.maxOutputTokens;
    if (this.limits.prices) this.usage.reservedCostUsd! += cost;
    return true;
  }
  record(usage?: { inputTokens: number; outputTokens: number }): void {
    if (!usage) return;
    if (![usage.inputTokens, usage.outputTokens].every((n) => Number.isSafeInteger(n) && n >= 0)) return;
    this.usage.requestsWithUsage++; this.usage.reportedInputTokens += usage.inputTokens; this.usage.reportedOutputTokens += usage.outputTokens;
    if (this.limits.prices) this.usage.reportedCostUsd! += (usage.inputTokens * this.limits.prices.inputPerMillion + usage.outputTokens * this.limits.prices.outputPerMillion) / 1e6;
  }
}
