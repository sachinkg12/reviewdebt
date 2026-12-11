import { describe, it, expect, vi } from 'vitest';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { analyzeGraph, planReview } from '@reviewdebt/graph';
import { ConversationService } from '../conversation/service.js';
import { ConversationRepository, EncryptedConversationStore } from '../conversation/storage.js';
import { defaultConversationProviders } from '../conversation/providers.js';
import { FileStateStore } from '../adapters/storage/files.js';
import { conversationBinding } from '../conversation/policy.js';
import type { ChangeAnalysis } from '../types.js';
import type { ConversationProvider, ConversationRequest } from '../conversation/types.js';
function fixture(content = 'export function pay(id: string) {\n return id;\n}\n'): ChangeAnalysis {
  const before = { ref: 'base', files: [{ path: 'src/pay.ts', content }, { path: 'src/caller.ts', content: "import {pay} from './pay'; pay('1');" }] }, after = { ref: 'head', files: before.files.map((f) => ({ ...f, content: f.content + '\n' })) };
  const graph = analyzeGraph(before, after), files = after.files.map((f) => ({ path: f.path, before: content, after: f.content, patch: '+\n' }));
  return { id: 'fixture', repositoryId: 'repo:fixture', repository: 'fixture', title: 'Change payment', demo: true, graph, files, contributions: [], warnings: [], plan: planReview(graph, files) };
}
function scripted(seen: ConversationRequest[]): ConversationProvider { return { id: 'scripted/model', destination: 'scripted offline fixture', answer: async (r) => { seen.push(r); return { answer: 'A source-backed fixture answer.', citations: r.sources.slice(0, 1).map((s) => ({ sourceId: s.id, startLine: s.startLine, endLine: s.startLine })), unknowns: ['Runtime behavior is unverified.'], usage: { inputTokens: 10, outputTokens: 10 } }; } }; }
describe('conversations, source scope and privacy', () => {
  it('a tightened sharing policy excludes old history and indirect answer quotes, not only new file reads', async () => {
    const a=fixture(),repository=new ConversationRepository(),seen:ConversationRequest[]=[],provider=scripted(seen),service=new ConversationService(repository,()=>provider),thread=await service.create(a,'PR:1','scripted');
    const first=await service.prepare(a,'PR:1',thread.id,{question:'Explain caller',mode:'selected',attachments:[{kind:'file',path:'src/caller.ts',side:'after'}]});const one=await service.send(a,'PR:1',first.id,true);
    const quoted=await service.prepare(a,'PR:1',thread.id,{question:'Quote this answer',mode:'selected',attachments:[{kind:'quote',turnId:one.turns[0]!.id,text:'source-backed'}]});const two=await service.send(a,'PR:1',quoted.id,true);
    const restricted=new ConversationService(repository,()=>provider,undefined,{deniedPaths:['src/caller.ts']});const preview=await restricted.prepare(a,'PR:1',thread.id,{question:'Explain payment',mode:'pr',attachments:[]});expect(preview.history).toEqual([]);expect(preview.sources.some((source)=>source.path==='src/caller.ts')).toBe(false);
    await expect(restricted.prepare(a,'PR:1',thread.id,{question:'Quote again',attachments:[{kind:'quote',turnId:two.turns[1]!.id,text:'source-backed'}]})).rejects.toThrow('sharing policy');expect(seen).toHaveLength(2);
  });

  it('preserves old paths for renames and reads an explicitly selected unchanged file', async () => {
    const a = fixture(), original = a.files[0]!; original.previousPath = 'src/old-pay.ts';
    const seen: ConversationRequest[] = [], service = new ConversationService(new ConversationRepository(), () => scripted(seen)), thread = await service.create(a, 'PR:1', 'scripted');
    const preview = await service.prepare(a, 'PR:1', thread.id, { question: 'Compare old code and this unchanged caller', mode: 'selected', attachments: [{ kind: 'file', path: 'src/pay.ts', side: 'before' }, { kind: 'file', path: 'src/caller.ts', side: 'after' }] });
    expect(preview.sources.map((s) => s.path)).toEqual(['src/old-pay.ts', 'src/caller.ts']); expect(preview.sources[0]!.ref).toBe(a.graph.baseRef); expect(seen).toHaveLength(0);
    expect((await service.send(a, 'PR:1', preview.id, true)).turns[0]!.status).toBe('complete');
  });
  it('fails closed on secret material, trusted path/provider restrictions, destination changes and expired previews', async () => {
    const a = fixture(), seen: ConversationRequest[] = []; let provider = scripted(seen), now = Date.now();
    const service = new ConversationService(new ConversationRepository(), () => provider, undefined, { allowedProviders: ['scripted'], deniedPaths: ['src/caller.ts'] }, () => now), thread = await service.create(a, 'PR:1', 'scripted');
    await expect(service.create(a, 'PR:1', 'other')).rejects.toThrow('excluded');
    await expect(service.prepare(a, 'PR:1', thread.id, { question: '-----BEGIN PRIVATE KEY-----' })).rejects.toThrow('credential');
    for (const attachment of [{ kind: 'text', name: 'example.txt', text: '-----BEGIN PRIVATE KEY-----' }, { kind: 'text', name: 'file.txt', text: '%PDF-fixture' }, { kind: 'file', path: 'src/caller.ts', side: 'after' }]) await expect(service.prepare(a, 'PR:1', thread.id, { question: 'Why?', attachments: [attachment as never] })).rejects.toThrow();
    const preview = await service.prepare(a, 'PR:1', thread.id, { question: 'Selected source', attachments: [{ kind: 'file', path: 'src/pay.ts', side: 'after' }] }); provider = { ...provider, destination: 'changed destination' };
    await expect(service.send(a, 'PR:1', preview.id, true)).rejects.toThrow('Destination'); provider = { ...provider, destination: thread.destination };
    now += 120001; await expect(service.send(a, 'PR:1', preview.id, true)).rejects.toThrow('expired'); expect(seen).toHaveLength(0);
  });
  it('rejects an unaffordable question before transmission and excludes analysis interpretations in selected-only mode', async () => {
    const a = fixture(), seen: ConversationRequest[] = [], service = new ConversationService(new ConversationRepository(), () => scripted(seen)), thread = await service.create(a, 'PR:1', 'scripted');
    const attachments = [{ kind: 'file' as const, path: 'src/pay.ts', side: 'after' as const }];
    await expect(service.prepare(a, 'PR:1', thread.id, { question: 'Why?', attachments, limits: { maxCostUsd: 0, prices: { inputPerMillion: 1, outputPerMillion: 1 } } })).rejects.toThrow(); expect(seen).toHaveLength(0);
    const broad = await service.prepare(a, 'PR:1', thread.id, { question: 'What is this PR?', mode: 'pr' }); expect(broad.sources.some((s) => s.origin === 'analysis')).toBe(true);
    const narrow = await service.prepare(a, 'PR:1', thread.id, { question: 'Only this', mode: 'selected', attachments }); expect(narrow.sources.every((s) => s.origin === 'repository' && s.path === 'src/pay.ts')).toBe(true);
  });
  it('requires exact preview consent, inherits selected context on follow-up, and isolates a new revision', async () => {
    const a = fixture(), seen: ConversationRequest[] = [], service = new ConversationService(new ConversationRepository(), () => scripted(seen)), thread = await service.create(a, 'PR:1', 'scripted');
    const preview = await service.prepare(a, 'PR:1', thread.id, { question: 'Explain this', mode: 'selected', attachments: [{ kind: 'selection', path: 'src/pay.ts', side: 'after', startLine: 1, endLine: 2 }] });
    expect(seen).toHaveLength(0); expect(preview.sources.map((s) => s.path)).toEqual(['src/pay.ts']); expect(preview.sourcePayloads.join('')).not.toContain('src/caller.ts');
    await expect(service.send(a, 'PR:1', preview.id, false)).rejects.toThrow('Confirm'); expect(seen).toHaveLength(0);
    const first = await service.send(a, 'PR:1', preview.id, true); expect(first.turns[0]!.status).toBe('complete');
    const followup = await service.prepare(a, 'PR:1', thread.id, { question: 'Explain further' }); expect(followup.history).toHaveLength(2); expect(followup.sources[0]!.startLine).toBe(1);
    const second = await service.send(a, 'PR:1', followup.id, true); expect(second.turns).toHaveLength(2);
    const newHead = fixture(); newHead.graph.headRef = 'another-head'; await expect(service.prepare(newHead, 'PR:1', thread.id, { question: 'Why?' })).rejects.toThrow('earlier or different revision');
    await expect(service.repository.get(conversationBinding(a, 'PR:2'), thread.id)).rejects.toThrow('another review scope');
    const differentTarget = { ...a, comparisonBaseRef: 'new-target-with-same-merge-base' }; await expect(service.prepare(differentTarget, 'PR:1', thread.id, { question: 'Different base policy?' })).rejects.toThrow('earlier or different revision');
  });
  it('excludes older broader context when the next question is selected-only and validates exact ranges/text', async () => {
    const a = fixture(), seen: ConversationRequest[] = [], service = new ConversationService(new ConversationRepository(), () => scripted(seen)), thread = await service.create(a, 'PR:1', 'scripted');
    const broad = await service.prepare(a, 'PR:1', thread.id, { question: 'Explain the PR', mode: 'pr' }); await service.send(a, 'PR:1', broad.id, true);
    const restricted = await service.prepare(a, 'PR:1', thread.id, { question: 'Only this', mode: 'selected', attachments: [{ kind: 'selection', path: 'src/pay.ts', side: 'after', startLine: 2, endLine: 2, startColumn: 2, endColumn: 8, expectedText: 'return' }] });
    expect(restricted.history).toEqual([]); expect(restricted.sources[0]!.text).toBe('return'); expect(restricted.warnings.join(' ')).toContain('out-of-scope');
    for (const attachment of [{ kind: 'selection', path: 'src/pay.ts', side: 'after', startLine: 999, endLine: 1000 }, { kind: 'selection', path: 'src/pay.ts', side: 'before', startLine: 1, endLine: 1, expectedText: 'invented' }, { kind: 'file', path: '../secret', side: 'after' }, { kind: 'file', path: '.env', side: 'after' }]) await expect(service.prepare(a, 'PR:1', thread.id, { question: 'Why', attachments: [attachment as never] })).rejects.toThrow();
  });
  it('processes every admitted part of a whole file and consolidates without overloading a request', async () => {
    const text = Array.from({ length: 1800 }, (_, i) => `export const value${i} = "${'x'.repeat(50)}";`).join('\n'), a = fixture(text), seen: ConversationRequest[] = [], service = new ConversationService(new ConversationRepository(), () => scripted(seen)), thread = await service.create(a, 'PR:1', 'scripted');
    await expect(service.prepare(a, 'PR:1', thread.id, { question: 'Entire file?', attachments: [{ kind: 'file', path: 'src/pay.ts', side: 'after' }], limits: { maxRequests: 1 } })).rejects.toThrow('needs up to'); expect(seen).toHaveLength(0);
    const preview = await service.prepare(a, 'PR:1', thread.id, { question: 'Explain the entire file', attachments: [{ kind: 'file', path: 'src/pay.ts', side: 'after' }], limits: { maxRequests: 100 } });
    expect(preview.sourceRequests).toBeGreaterThan(1); const completed = await service.send(a, 'PR:1', preview.id, true); expect(completed.turns[0]!.status).toBe('complete');
    expect(seen.filter((r) => r.phase === 'source').flatMap((r) => r.sources).map((s) => s.text).join('')).toBe(a.files[0]!.after);
    expect(seen.some((r) => r.phase === 'synthesis')).toBe(true); expect(seen.every((r) => Buffer.byteLength(JSON.stringify({ instructions: r.instructions, messages: r.messages })) <= 24000)).toBe(true);
  });
  it('handles supplied Unicode, answer quotes and invalid model citations without treating text as repository evidence', async () => {
    const a = fixture(), seen: ConversationRequest[] = [], provider = scripted(seen), service = new ConversationService(new ConversationRepository(), () => provider), thread = await service.create(a, 'PR:1', 'scripted');
    const preview = await service.prepare(a, 'PR:1', thread.id, { question: 'Explain', attachments: [{ kind: 'text', name: 'example.py', text: 'value = "世界🌎"' }] }); expect(preview.sources[0]!.origin).toBe('supplied');
    const result = await service.send(a, 'PR:1', preview.id, true), turn = result.turns[0]!;
    const quote = await service.prepare(a, 'PR:1', thread.id, { question: 'Explain this phrase', attachments: [{ kind: 'quote', turnId: turn.id, text: 'source-backed' }] }); expect(quote.sources[0]!.origin).toBe('answer'); expect(quote.sources[0]!.text).toContain('originalReferences');
    provider.answer = async () => ({ answer: 'Invented source', citations: [{ sourceId: 'secret', startLine: 1, endLine: 1 }], unknowns: [] });
    const bad = await service.send(a, 'PR:1', quote.id, true); expect(bad.turns.at(-1)!.status).toBe('failed'); expect(bad.turns.at(-1)!.answer).toBeUndefined();
  });
  it('supports cancellation, single-use previews and concurrent-write guards without accepting a late answer', async () => {
    const a = fixture(), seen: ConversationRequest[] = [], provider = scripted(seen); let started!: () => void; const begun = new Promise<void>((r) => { started = r; });
    provider.answer = async (_r, invocation) => { started(); await new Promise<void>((_, reject) => invocation.signal.addEventListener('abort', () => reject(new Error('private provider details')), { once: true })); throw new Error('unreachable'); };
    const service = new ConversationService(new ConversationRepository(), () => provider), thread = await service.create(a, 'PR:1', 'scripted'), preview = await service.prepare(a, 'PR:1', thread.id, { question: 'Explain' });
    const running = service.send(a, 'PR:1', preview.id, true); await begun;
    await expect(service.prepare(a, 'PR:1', thread.id, { question: 'Concurrent' })).rejects.toThrow('already running'); expect(service.cancel(thread.id)).toBe(true);
    const cancelled = await running; expect(cancelled.turns[0]!.status).toBe('cancelled'); expect(JSON.stringify(cancelled)).not.toContain('private provider details');
    await expect(service.send(a, 'PR:1', preview.id, true)).rejects.toThrow('expired');
  });
  it('remembers only encrypted state, resumes in a new instance, expires and deletes without resurrection', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'reviewdebt-chat-')), key = Buffer.alloc(32, 7).toString('base64'), a = fixture(); let now = Date.now();
    try {
      const raw = new FileStateStore(directory), repo = new ConversationRepository(new EncryptedConversationStore(raw, key), () => now), service = new ConversationService(repo, () => scripted([]), undefined, {}, () => now);
      await expect(new ConversationService(new ConversationRepository(), () => scripted([])).create(a, 'PR:1', 'scripted', { remember: true })).rejects.toThrow('encrypted');
      const thread = await service.create(a, 'PR:1', 'scripted', { remember: true, retentionDays: 1 }), preview = await service.prepare(a, 'PR:1', thread.id, { question: 'Confidential question', attachments: [{ kind: 'text', name: 'test.txt', text: 'CONFIDENTIAL_SOURCE' }] }); await service.send(a, 'PR:1', preview.id, true);
      const name = (await readdir(join(directory, 'conversations'))).find((n) => n.endsWith('.json'))!, stored = await readFile(join(directory, 'conversations', name), 'utf8'); expect(stored).not.toContain('CONFIDENTIAL_SOURCE'); expect(stored).not.toContain('Confidential question');
      const reopened = new ConversationRepository(new EncryptedConversationStore(new FileStateStore(directory), key), () => now); expect((await reopened.get(thread.binding, thread.id)).turns).toHaveLength(1);
      await expect(new ConversationRepository(new EncryptedConversationStore(raw, Buffer.alloc(32, 8).toString('base64'))).get(thread.binding, thread.id)).rejects.toThrow('authenticated');
      now += 86400001; await expect(reopened.get(thread.binding, thread.id)).rejects.toThrow('expired'); await reopened.delete(thread.binding, thread.id); now -= 86400001; await expect(reopened.get(thread.binding, thread.id)).rejects.toThrow('missing');
    } finally { await rm(directory, { recursive: true, force: true }); }
  });
  it.each(['openai', 'anthropic', 'local'])('maps real %s transport envelopes, conversation turns and token usage without executing tools', async (id) => {
    const answer = { answer: 'Fixture answer', citations: [], unknowns: [], usage: { inputTokens: 999999, outputTokens: 999999 } }, env = { OPENAI_API_KEY: 'fixture', OPENAI_MODEL: 'fixture-model', ANTHROPIC_API_KEY: 'fixture', ANTHROPIC_MODEL: 'fixture-model', LOCAL_MODEL: 'fixture-model' };
    const value = id === 'openai' ? { output: [{ content: [{ type: 'output_text', text: JSON.stringify(answer) }] }], usage: { input_tokens: 12, output_tokens: 5 } } : id === 'anthropic' ? { content: [{ type: 'text', text: JSON.stringify(answer) }], usage: { input_tokens: 12, output_tokens: 5 } } : { choices: [{ message: { content: JSON.stringify(answer) } }], usage: { prompt_tokens: 12, completion_tokens: 5 } };
    const request = vi.fn(async () => new Response(JSON.stringify(value))), provider = defaultConversationProviders.create(id, env, request);
    const result = await provider.answer({ instructions: 'Fixture instructions', messages: [{ role: 'user', content: 'Question' }, { role: 'assistant', content: 'Prior answer' }, { role: 'user', content: 'Follow-up' }], sources: [], phase: 'source' }, { signal: new AbortController().signal, maxOutputTokens: 100, timeoutMs: 1000 });
    expect(result.usage).toEqual({ inputTokens: 12, outputTokens: 5 }); const init = request.mock.calls[0]![1] as RequestInit, body = JSON.parse(String(init.body)); expect(init.redirect).toBe('error'); expect(body.tools).toBeUndefined();
    expect(JSON.stringify(body)).toContain('Follow-up'); if (id === 'openai') expect(body.store).toBe(false);
  });
});
