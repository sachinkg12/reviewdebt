import type { ReviewUnit } from '@reviewdebt/graph';
import type { Explanation } from '../types.js';
export function validateExplanation(raw: string, unit: ReviewUnit, provider: string, model?: string): Explanation {
  const text = raw.trim().replace(/^```(?:json)?\s*/, '').replace(/\s*```$/, '').trim();
  let data; try { data = JSON.parse(text); } catch { throw new Error('Provider returned a malformed JSON explanation; no response text was included in the error.'); }
  if (!data || typeof data.summary !== 'string' || !Array.isArray(data.changes) || !Array.isArray(data.questions) || !Array.isArray(data.unknowns)) throw new Error('Provider returned an invalid explanation.');
  const allowed = new Set(unit.evidenceIds);
  if (data.changes.some((c: { statement: unknown; evidenceIds: unknown }) => !c || typeof c.statement !== 'string' || !Array.isArray(c.evidenceIds) || !c.evidenceIds.length || c.evidenceIds.some((id: unknown) => typeof id !== 'string' || !allowed.has(id)))) {
    throw new Error('Provider returned a claim without a valid source reference.');
  }
  if (data.changes.some((c: { evidenceIds: string[] }) => !c.evidenceIds.some((id) => !id.startsWith('pr:')))) throw new Error('Behavior changes require code evidence, not just author statements.');
  if ([...data.questions, ...data.unknowns].some((s) => typeof s !== 'string')) throw new Error('Provider returned invalid questions or unknowns.');
  const cited = (ids: unknown) => Array.isArray(ids) && ids.length > 0 && ids.every((id: unknown) => typeof id === 'string' && allowed.has(id));
  if (data.intent !== undefined && (!data.intent || typeof data.intent.statement !== 'string' || !['author-stated', 'inferred'].includes(data.intent.basis) || !cited(data.intent.evidenceIds))) throw new Error('Provider returned invalid intent or references.');
  if (data.effects !== undefined && (!Array.isArray(data.effects) || data.effects.some((e: { statement: unknown; assumption: unknown; validation: unknown; evidenceIds: unknown }) => !e || typeof e.statement !== 'string' || typeof e.assumption !== 'string' || typeof e.validation !== 'string' || !cited(e.evidenceIds) || !(e.evidenceIds as string[]).some((id) => !id.startsWith('pr:'))))) throw new Error('Provider returned an effect without code evidence, assumptions, or validation.');
  for (const claim of [...data.changes, ...(data.effects ?? [])]) if (claim.assertion !== undefined &&
    (!claim.assertion || ['subject', 'predicate', 'value'].some((key) => typeof claim.assertion[key] !== 'string' || !claim.assertion[key].trim() || claim.assertion[key].length > 500))) throw new Error('Provider returned invalid structured assertion metadata.');
  return { provider, model, summary: data.summary, changes: data.changes, questions: data.questions, unknowns: data.unknowns,
    ...(data.intent !== undefined ? { intent: data.intent } : {}), ...(data.effects !== undefined ? { effects: data.effects } : {}) };
}
