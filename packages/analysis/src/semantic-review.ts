import type { ReviewUnit } from '@reviewdebt/graph';
import { promptFor } from './explain.js';
import type { ExplanationProvider } from './explain.js';
import { validateExplanation } from './validation/explanation.js';
import type { ChangeAnalysis, Explanation, ReviewEvidence, SemanticReviewRun } from './types.js';
import type { StateStore, RunCheckpoint } from './ports/storage.js';
import type { ReviewPlanner, ReviewScheduler, ExplanationValidator } from './ports/review.js';
import { dependencyPlanner, reviewScheduler } from './planning/dependency.js';
import { ModelBudget } from './domain/budget.js';
import type { ReviewBudget } from './domain/budget.js';
import { digest } from './domain/hash.js';
import { unitCacheKey, reusable } from './application/cache.js';
import type { CachedExplanation } from './application/cache.js';
import { ExplanationValidators, criticalEvidenceValidator } from './validation/pipeline.js';
import { collectFindings } from './domain/findings.js';
import { ProviderRequestError } from './adapters/providers/http.js';
import { assertReviewRequestSharing } from './domain/source-policy.js';
const bytes = (s: string) => Buffer.byteLength(s, 'utf8');
function clipped(s: string, budget: number): string { let out = '', size = 0; for (const c of s) { size += bytes(c); if (size > budget) break; out += c; } return out; }
export function reviewEvidence(analysis: ChangeAnalysis): ReviewEvidence[] {
  const g = analysis.graph, sources = new Map(analysis.files.map((f) => [f.path, f]));
  const references: ReviewEvidence[] = [
    { id: 'pr:title', label: analysis.title, sources: [] },
    ...(analysis.description ? [{ id: 'pr:description', label: analysis.description, sources: [] }] : []),
    ...g.nodes.filter((n) => n.path).map((n) => ({ id: n.id, label: n.label, sources: [n.before, n.after].filter((s) => !!s).map((s) => {
      const content = sources.get(s.path)?.[s.ref === g.baseRef ? 'before' : 'after'];
      return { ...s, code: content?.split('\n').slice(s.line - 1, s.line + 7).join('\n') };
    }) })),
    ...g.edges.map((e) => ({ id: e.id, label: `${e.relation}: ${e.source} → ${e.target}`, sources: e.evidence })),
    ...(g.review?.functions.map((f) => ({ id: `contract:${f.id}`, contextual: true, label: `${f.name}: ${f.before?.signature ?? '(new)'} → ${f.after?.signature ?? '(removed)'}`, sources: [f.before?.evidence, f.after?.evidence].filter((s) => !!s) })) ?? []),
    ...(g.review?.calls.map((c) => ({ id: c.id, contextual: true, label: `${c.caller} calls ${c.callee}`, sources: [c.evidence] })) ?? []),
    ...(g.review?.callChecks.map((c) => ({ id: `check:${c.callId}`, contextual: true, label: c.statement, sources: c.evidence })) ?? []),
    ...(g.review?.observations.map((o) => ({ id: o.id, contextual: true, label: o.statement, sources: [o.evidence] })) ?? []),
  ];
  references.push(...(analysis.contributions?.flatMap((c) => c.evidence) ?? []));
  if (new Set(references.map((r) => r.id)).size !== references.length) throw new Error('Analysis evidence IDs must be unique across plugins.');
  return references.map((r) => ({ ...r, label: clipped(r.label, 2000), sources: r.sources.map((s) => ({ ...s, code: s.code ? clipped(s.code, 1600) : undefined })) }));
}
export interface SemanticReviewOptions {
  maxRequests?: number; budgetBytes?: number; cache?: Map<string, Explanation>; store?: StateStore;
  budget?: Partial<ReviewBudget>; planner?: ReviewPlanner; scheduler?: ReviewScheduler; validators?: ExplanationValidator[];
  signal?: AbortSignal; maxDurationMs?: number; requestTimeoutMs?: number; retries?: number;
  onProgress?: (event: { unitId: string; stage: string; status: string; completed: number; planned: number }) => void;
}
type Capsule = { unitId: string; explanation: Explanation };
/** Shared application pipeline. Model calls, budgeting, state, scheduling, and validators are replaceable ports. */
export async function runSemanticReview(analysis: ChangeAnalysis, provider: ExplanationProvider, options: SemanticReviewOptions = {}): Promise<SemanticReviewRun> {
  const maxRequests = options.budget?.maxRequests ?? options.maxRequests ?? 12;
  const budgetBytes = options.budget?.inputBytes ?? options.budgetBytes ?? 32000, outputTokens = options.budget?.maxOutputTokens ?? 2000;
  if (!Number.isSafeInteger(maxRequests) || maxRequests < 2 || maxRequests > 1000) throw new Error('Model request limit must be between 2 and 1000, including synthesis and retries.');
  if (!Number.isSafeInteger(budgetBytes) || budgetBytes < 12000 || budgetBytes > 1000000) throw new Error('Model input budget must be between 12000 and 1000000 bytes.');
  if (!Number.isSafeInteger(outputTokens) || outputTokens < 16 || outputTokens > 32000) throw new Error('Model output limit must be between 16 and 32000 tokens.');
  const duration = options.maxDurationMs ?? 1200000;
  if (!Number.isSafeInteger(duration) || duration < 1 || duration > 86400000) throw new Error('Review duration must be between 1 ms and 24 hours.');
  const retries = options.retries ?? 1; if (!Number.isSafeInteger(retries) || retries < 0 || retries > 5) throw new Error('Retries must be between 0 and 5.');
  const timer = AbortSignal.timeout(duration), signal = options.signal ? AbortSignal.any([options.signal, timer]) : timer;
  const budget = new ModelBudget({ ...options.budget, maxRequests, inputBytes: budgetBytes, maxOutputTokens: outputTokens });
  const validator = new ExplanationValidators(options.validators ?? [criticalEvidenceValidator]);
  const evidence = reviewEvidence(analysis), catalog = new Map(evidence.map((e) => [e.id, e]));
  const plan = (options.planner ?? dependencyPlanner).plan(analysis, budgetBytes - 8000);
  const ordered = (options.scheduler ?? reviewScheduler).order(plan.units, analysis);
  const cache = options.cache ?? new Map<string, Explanation>();
  const coverage: SemanticReviewRun['coverage'] = { planned: plan.units.length, completed: 0, pending: plan.units.length,
    omittedPaths: [...new Set([...plan.omittedPaths, ...(analysis.truncatedPaths ?? [])])], sourceRequests: 0, synthesisRequests: 0, cachedResults: 0, budgetBytes, maxInputBytes: 0, contextItemsOmitted: 0 };
  const failures: SemanticReviewRun['failures'] = [], results: SemanticReviewRun['results'] = [], validation: NonNullable<SemanticReviewRun['validation']> = [];
  const units: SemanticReviewRun['units'] = ordered.map((u) => ({ id: u.id, phase: u.phase, paths: u.paths, evidenceIds: u.evidenceIds, status: 'pending' }));
  const stateWarnings: string[] = [], checkpointKey = digest({ repository: analysis.repositoryId ?? analysis.repository, base: analysis.graph.baseRef, head: analysis.graph.headRef, provider: provider.id, version: 2 });
  async function checkpoint(status: RunCheckpoint['status'] = 'running') {
    if (!options.store) return;
    try { await options.store.put<RunCheckpoint>('runs', checkpointKey, { version: 1, repositoryId: analysis.repositoryId ?? analysis.repository,
      baseRef: analysis.graph.baseRef, headRef: analysis.graph.headRef, provider: provider.id, status, units: units.map((u) => ({ id: u.id, status: u.status })) }); }
    catch { if (!stateWarnings.length) stateWarnings.push('Persistent run state could not be written. The in-process result is retained.'); }
  }
  const authorIntent = { title: clipped(analysis.title, 600), description: clipped(analysis.description ?? '', 1800), basis: 'author statements, not verified behavior' };
  const metadataIds = ['pr:title', ...(analysis.description ? ['pr:description'] : [])];
  const sourceScope = { indexedScopeIncomplete: !!(analysis.contributions?.some((c) => c.coverage?.status === 'partial') || analysis.sourceCoverage?.before.omitted.length || analysis.sourceCoverage?.after.omitted.length),
    warning: 'This is one source portion, not a complete PR review. External callers and runtime behavior are not established.' };
  const scope = () => ({ baseRef: analysis.graph.baseRef, headRef: analysis.graph.headRef, planned: coverage.planned, reviewed: results.length,
    pending: coverage.planned - results.length, omittedPaths: coverage.omittedPaths.length,
    extraction: { parsedPaths: analysis.graph.metrics.parsedFiles, unsupportedPaths: analysis.graph.metrics.unsupportedFiles, unresolvedImports: analysis.graph.metrics.unresolvedImports },
    warnings: analysis.warnings.slice(0, 8).map((w) => clipped(w, 240)),
    warning: 'Processing coverage is not correctness or complete repository coverage. External callers and test execution are unknown.' });
  function unit(id: string, phase: ReviewUnit['phase'], paths: string[], ids: string[], payload: object): ReviewUnit {
    const text = JSON.stringify(payload); return { id, phase, component: 'pull request', paths, evidenceIds: ids, payload: text, inputBytes: bytes(text), part: 1, parts: 1 };
  }
  function contextual(original: ReviewUnit): ReviewUnit {
    const selected: ReviewEvidence[] = [], ids = [...new Set([...original.evidenceIds, ...metadataIds])];
    const relevant = evidence.filter((e) => e.contextual && !ids.includes(e.id) && e.sources.some((s) => original.paths.includes(s.path)));
    const payload = () => ({ task: 'Explain before/after behavior, supported intent, possible effects, and validation. Do not include commit hashes or global processing counts in generated prose.',
      authorIntent, scope: sourceScope, evidenceIds: ids, source: JSON.parse(original.payload), relatedEvidence: selected, omittedRelatedEvidence: relevant.length - selected.length });
    for (const e of relevant) { selected.push(e); ids.push(e.id); if (bytes(JSON.stringify(payload())) > budgetBytes) { selected.pop(); ids.pop(); } }
    coverage.contextItemsOmitted += relevant.length - selected.length;
    return unit(original.id, original.phase, original.paths, ids, payload());
  }
  async function invoke(u: ReviewUnit, stage: 'source' | 'synthesis', mayUseLastCall = stage === 'synthesis'): Promise<Explanation | undefined> {
    let record = units.find((r) => r.id === u.id);
    if (!record) { record = { id: u.id, phase: u.phase, paths: u.paths, evidenceIds: u.evidenceIds, status: 'pending' }; units.push(record); }
    record.inputBytes = u.inputBytes; record.evidenceIds = u.evidenceIds;
    coverage.maxInputBytes = Math.max(coverage.maxInputBytes, u.inputBytes);
    if (u.inputBytes > budgetBytes) { record.status = 'failed'; failures.push({ unitId: u.id, reason: 'Evidence exceeds the input byte budget; no request was sent.' }); return; }
    try { assertReviewRequestSharing(u, provider.sourceSharingPolicy, u.evidenceIds.flatMap((id) => catalog.get(id)?.sources.map((source) => source.path) ?? [])); }
    catch { record.status = 'failed'; failures.push({unitId:u.id,reason:'Source-sharing policy excluded this request; no model call or cached interpretation was admitted.'}); await checkpoint(); return; }
    const key = unitCacheKey(analysis, u, provider.id, outputTokens, provider.sourceSharingPolicy);
    let output = cache.get(key), cached = !!output;
    if (!output && options.store) {
      try { const entry = await options.store.get<CachedExplanation>('explanations', key); if (entry && reusable(entry, analysis, provider.id)) { output = entry.explanation; cached = true; } }
      catch { stateWarnings.push('A persistent result could not be read; this request is not treated as cached.'); }
    }
    if (!output) {
      for (let attempt = 0; attempt <= retries; attempt++) {
        if (!mayUseLastCall && budget.usage.requests >= maxRequests - 1) {
          if (attempt) { record.status = 'failed'; failures.push({ unitId: u.id, reason: 'A model retry could not fit while retaining the final synthesis request.' }); await checkpoint(); }
          return;
        }
        if (signal.aborted || !budget.reserve(promptFor(u))) return;
        if (stage === 'source') coverage.sourceRequests++; else coverage.synthesisRequests++;
        options.onProgress?.({ unitId: u.id, stage, status: 'running', completed: results.length, planned: plan.units.length });
        try {
          output = await provider.explain(u, { signal, maxOutputTokens: outputTokens, timeoutMs: options.requestTimeoutMs ?? 90000 });
          budget.record(output.usage); break;
        } catch (error) {
          if (error instanceof ProviderRequestError && error.retryable && attempt < retries && !signal.aborted) {
            const delay = Math.max(error.retryAfterMs, Math.min(1000, 100 * 2 ** attempt));
            await new Promise<void>((accept) => { const finish = () => { clearTimeout(handle); signal.removeEventListener('abort', finish); accept(); }; const handle = setTimeout(finish, delay); signal.addEventListener('abort', finish, { once: true }); });
            continue;
          }
          record.status = 'failed'; failures.push({ unitId: u.id, reason: error instanceof Error ? error.message.slice(0, 300) : 'Model request failed.' });
          await checkpoint(); return;
        }
      }
    }
    if (!output) return;
    try {
      if (bytes(JSON.stringify(output)) > 100000) throw new Error('Model result exceeded the accepted size.');
      const usage = output.usage;
      output = validateExplanation(JSON.stringify(output), u, output.provider || provider.id, output.model);
      if (usage) output.usage = usage;
      if (stage === 'synthesis' && (!output.intent || !output.effects)) throw new Error('The model omitted the requested intent or possible-effect fields. No consolidated explanation was accepted.');
      const issues = validator.validate(output, u, analysis); validation.push(...issues);
      if (issues.some((issue) => issue.severity === 'error')) throw new Error('An explanation validator rejected this result.');
      cache.set(key, output); record.status = 'accepted'; if (cached) coverage.cachedResults++;
      if (options.store && !cached) {
        try { await options.store.put<CachedExplanation>('explanations', key, { version: 2, provider: provider.id, baseRef: analysis.graph.baseRef, headRef: analysis.graph.headRef, explanation: output }); }
        catch { stateWarnings.push('A model result could not be persisted. In-process results remain available.'); }
      }
      options.onProgress?.({ unitId: u.id, stage, status: cached ? 'cached' : 'accepted', completed: results.length + (stage === 'source' ? 1 : 0), planned: plan.units.length });
      await checkpoint(); return output;
    } catch (error) {
      cache.delete(key); record.status = 'failed'; failures.push({ unitId: u.id, reason: error instanceof Error ? error.message : 'Invalid model result.' }); await checkpoint(); return;
    }
  }
  let sequence = 0;
  function synthesis(items: Capsule[], assign = false): ReviewUnit {
    const allRequired = analysis.contributions?.flatMap((c) => c.findings.filter((f) => f.severity === 'high')) ?? [];
    const required = allRequired.slice(0, 24);
    const ids = [...new Set([...metadataIds, ...items.flatMap((r) => [...(r.explanation.intent?.evidenceIds ?? []), ...r.explanation.changes.flatMap((c) => c.evidenceIds), ...(r.explanation.effects?.flatMap((e) => e.evidenceIds) ?? [])]), ...required.flatMap((f) => f.evidenceIds)])];
    const grounding: ReviewEvidence[] = [], references = ids.map((id) => catalog.get(id)).filter((e) => !!e);
    const payload = () => ({ task: 'Produce ONE coherent PR explanation. Preserve cited behavior, assumptions, unresolved questions, disagreements, and incomplete scope. Do not invent facts. Return intent and effects (possibly empty). Static findings remain independent of this interpretation.',
      authorIntent, scope: scope(), evidenceIds: ids, reports: items, requiredObservations: required.map((f) => ({ statement: f.statement, evidenceIds: f.evidenceIds })), requiredObservationsOmitted: allRequired.length - required.length, grounding,
      groundingItemsOmitted: references.length - grounding.length, warning: 'Model reports and summaries are not verified facts; source excerpts may be incomplete.' });
    for (const e of references) { grounding.push(e); if (bytes(JSON.stringify(payload())) > budgetBytes) grounding.pop(); }
    return unit(`synthesis:${assign ? ++sequence : 'preview'}`, 'synthesis', [], ids, payload());
  }
  let frontier: Capsule[] = [];
  async function compact(): Promise<boolean> {
    if (frontier.length < 2) return false;
    const groups: Capsule[][] = []; let batch: Capsule[] = [];
    for (const item of frontier) { if (batch.length && synthesis([...batch, item]).inputBytes > budgetBytes) { groups.push(batch); batch = []; } batch.push(item); }
    if (batch.length) groups.push(batch);
    if (groups.every((g) => g.length === 1)) return false;
    const next: Capsule[] = [];
    for (const group of groups) {
      if (group.length === 1) { next.push(group[0]!); continue; }
      const u = synthesis(group, true), explanation = await invoke(u, 'synthesis', false);
      if (explanation) next.push({ unitId: u.id, explanation }); else next.push(...group);
    }
    if (next.length >= frontier.length) return false;
    frontier = next; return true;
  }
  await checkpoint();
  for (const original of ordered) {
    // Keep a call available for a final interpretation. Cached source results do not spend this reserve.
    if (signal.aborted) break;
    const explanation = await invoke(contextual(original), 'source');
    if (explanation) { results.push({ unitId: original.id, explanation }); frontier.push({ unitId: original.id, explanation }); }
    if (frontier.length > 1 && synthesis(frontier).inputBytes > budgetBytes && budget.usage.requests < maxRequests - 1) await compact();
  }
  coverage.completed = results.length; coverage.pending = plan.units.length - results.length;
  let final: Explanation | undefined;
  while (!signal.aborted && frontier.length > 1 && synthesis(frontier).inputBytes > budgetBytes && budget.usage.requests < maxRequests) if (!await compact()) break;
  if (!signal.aborted && frontier.length === 1 && frontier[0]!.unitId.startsWith('synthesis:')) final = frontier[0]!.explanation;
  else if (!signal.aborted && frontier.length && synthesis(frontier).inputBytes <= budgetBytes) final = await invoke(synthesis(frontier, true), 'synthesis');
  if (signal.aborted) failures.push({ unitId: 'review', reason: 'Review cancelled or its duration limit expired. Accepted results remain available for resume.' });
  else if (!final && results.length && !failures.some((f) => f.unitId.startsWith('synthesis'))) failures.push({ unitId: 'synthesis', reason: 'No consolidated explanation was accepted within the configured budgets. Source results and pending units are retained.' });
  if (!results.length && !failures.length) failures.push({ unitId: 'source', reason: budget.usage.stopReason ?? 'No reviewable source excerpts were available.' });
  const status = final && !coverage.pending && !coverage.omittedPaths.length && !failures.length ? 'complete' : results.length ? 'partial' : 'unavailable';
  await checkpoint(status);
  const run: SemanticReviewRun = { status, provider: provider.id, baseRef: analysis.graph.baseRef, headRef: analysis.graph.headRef, explanation: final, evidence, coverage, results, units, failures,
    accounting: budget.usage, validation, staticFindings: analysis.contributions?.flatMap((c) => c.findings) ?? [],
    limitations: ['Source references and configured validators are checked; semantic truth, production behavior, and test execution are not established.',
      'Cached source interpretations are invalidated by selected source, direct callers, transitive dependencies, plugin versions, provider identity, and prompt content. Persistent storage must be retained to resume another process.',
      'Token and dollar limits use the configured counter and explicit prices. Non-exact counters and missing provider usage remain labeled estimates.',
      'Summarization can lose information. Static findings, validation warnings, intermediate results, and omitted source context are retained separately.',
      ...new Set(stateWarnings), ...(coverage.contextItemsOmitted ? [`${coverage.contextItemsOmitted} related source items did not fit the model input.`] : []),
      ...(analysis.description && bytes(analysis.description) > 1800 ? ['The author description was truncated for model input.'] : [])] };
  run.findingReview = collectFindings(analysis, run);
  for (const disagreement of run.findingReview.disagreements) validation.push({ validator: 'interpretation-disagreement', severity: 'warning', statement: disagreement.reason, evidenceIds: run.findingReview.findings.filter((f) => disagreement.findingIds.includes(f.id)).flatMap((f) => f.evidenceIds) });
  if (run.findingReview.absentFromFinal.length) validation.push({ validator: 'source-finding-retention', severity: 'warning', statement: `${run.findingReview.absentFromFinal.length} retained source findings have neither an exact statement nor shared citations in the final explanation. Inspect the retained records.` });
  try { await options.store?.maintain?.(); } catch { run.limitations.push('State retention maintenance failed; accepted results remain available in this report.'); }
  return run;
}

