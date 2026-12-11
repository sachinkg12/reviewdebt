import { describe, it, expect } from 'vitest';
import { collectFindings, reviewAttention } from '../domain/findings.js';
import { ReviewHistoryRepository } from '../history/repository.js';
import { MemoryStateStore } from '../adapters/storage/memory.js';
import { FileStateStore } from '../adapters/storage/files.js';
import { analysis, answer } from './helpers.js';
import { runSemanticReview } from '../semantic-review.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const path = 'src/a.ts';
function change(head = 'one', statement = 'caller supplies 1 argument; target requires 2.', line = 1) {
  const a = analysis({ [path]: 'export const a=0;' }, { [path]: 'export const a=1;' }, head);
  a.contributions = [{ plugin: 'source', version: '1', evidence: [{ id: 'source:call', label: statement, sources: [{ path, ref: head, line, detail: 'Caller' }] }],
    findings: [{ id: 'unstable:line-' + line, subject: 'src/a.ts#caller-to-target', rule: 'required-argument', severity: 'high', category: 'compatibility', statement, evidenceIds: ['source:call'], paths: [path], validation: 'Typecheck.' }], limitations: [] }];
  a.findingReview = collectFindings(a); return a;
}
describe('structured findings and PR history', () => {
  it('previews and copies a deliberate identity migration without overwriting decisions',async()=>{
    const history=new ReviewHistoryRepository(new MemoryStateStore()),a=change(),first=await history.record(a,'PR:1');await history.disposition(a.repositoryId!,'PR:1',first.findings[0]!.id,'acknowledged','Inspected source','reviewer');const source=await history.get(a.repositoryId!,'PR:1');
    expect((await history.migrate(a.repositoryId!,'logical','PR:1',source!.generation)).applied).toBe(false);expect(await history.get('logical','PR:1')).toBeUndefined();
    await history.migrate(a.repositoryId!,'logical','PR:1',source!.generation,true);expect((await history.get('logical','PR:1'))!.findings[0]!.disposition.state).toBe('acknowledged');expect((await history.get(a.repositoryId!,'PR:1'))!.generation).toBe(source!.generation);
    await expect(history.migrate(a.repositoryId!,'logical','PR:1',source!.generation,true)).rejects.toThrow('occupied');
  });
  it('retains duplicate origins and exposes scoped disagreements instead of silently choosing a value', async () => {
    const a = change();
    const run = await runSemanticReview(a, { id: 'scripted', explain: async (unit) => answer(unit) });
    const original = run.results[0]!;
    const yes = { ...original.explanation, changes: [{ statement: 'A record is retained.', evidenceIds: ['file:' + path], assertion: { subject: 'record', predicate: 'retained', value: 'yes' } }] };
    const no = { ...yes, changes: [{ ...yes.changes[0]!, statement: 'A record is not retained.', assertion: { subject: 'record', predicate: 'retained', value: 'no' } }] };
    run.results = [{ unitId: 'source:1', explanation: yes }, { unitId: 'source:2', explanation: yes }, { unitId: 'source:3', explanation: no }];
    run.explanation = { ...yes, changes: [] , effects: [] };
    const records = collectFindings(a, run);
    expect(records.findings.find((f) => f.statement === 'A record is retained.')!.origins).toEqual(['source:1', 'source:2']);
    expect(records.disagreements[0]!.status).toBe('unresolved'); expect([...records.disagreements[0]!.values].sort()).toEqual(['no', 'yes']);
    expect(records.absentFromFinal.length).toBeGreaterThan(0);
  });
  it('keeps identity through moved lines and changed numeric argument counts, dispositions through restart, and partial absences unverified', async () => {
    const root = await mkdtemp(join(tmpdir(), 'reviewdebt-history-'));
    try {
      const first = change(), repo = new ReviewHistoryRepository(new FileStateStore(root));
      const one = await repo.record(first, 'PR:7'), id = one.findings[0]!.id;
      await repo.disposition(first.repositoryId!, 'PR:7', id, 'dismissed', 'Covered by the adapter.', 'reviewer');
      const fresh = new ReviewHistoryRepository(new FileStateStore(root));
      const two = await fresh.record(change('two', 'caller supplies 1 argument; target requires 3.', 20), 'PR:7', 'one');
      expect(two.findings[0]).toMatchObject({ id, lifecycle: 'continuing', disposition: { state: 'dismissed', reviewer: 'reviewer' } });
      const incomplete = change('three'); incomplete.contributions = []; incomplete.findingReview = collectFindings(incomplete);
      const three = await fresh.record(incomplete, 'PR:7', 'two');
      expect(three.findings[0]!.lifecycle).toBe('unverified');
      const complete = change('four'); complete.contributions![0]!.findings = []; complete.findingReview = collectFindings(complete);
      const four = await fresh.record(complete, 'PR:7', 'three');
      expect(four.findings[0]!.lifecycle).toBe('resolved');
      const five = await fresh.record(change('five'), 'PR:7', 'four'); expect(five.findings[0]!.lifecycle).toBe('reopened');
      await expect(fresh.record(change('old'), 'PR:7', 'one')).rejects.toThrow('advanced');
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it('does not resolve a previous finding when that plugin reports an incomplete comparison', async () => {
    const repo = new ReviewHistoryRepository(new MemoryStateStore()); await repo.record(change(), 'partial-schema');
    const broken = change('two'); broken.contributions![0]!.findings = []; broken.contributions![0]!.coverage = { status: 'partial', omittedPaths: [path] }; broken.findingReview = collectFindings(broken);
    const updated = await repo.record(broken, 'partial-schema', 'one'); expect(updated.findings[0]!.lifecycle).toBe('unverified'); expect(reviewAttention(broken).level).toBe('incomplete');
  });
  it('serializes independent file-store updates and protects dispositions from a concurrent revision update', async () => {
    const root = await mkdtemp(join(tmpdir(), 'reviewdebt-transactions-'));
    try {
      const a = change(), left = new ReviewHistoryRepository(new FileStateStore(root)), right = new ReviewHistoryRepository(new FileStateStore(root));
      const first = await left.record(a, 'PR:8'), id = first.findings[0]!.id;
      await Promise.all([left.disposition(a.repositoryId!, 'PR:8', id, 'acknowledged', 'Checking.', 'reviewer'), right.record(change('two'), 'PR:8', 'one')]);
      expect((await left.get(a.repositoryId!, 'PR:8'))!.findings[0]!.disposition.state).toBe('acknowledged');
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it('explains priority independently of legacy scores and rejects silent dismissals', async () => {
    const a = change(); expect(reviewAttention(a).level).toBe('high');
    const history = new ReviewHistoryRepository(new MemoryStateStore()); const one = await history.record(a, 'PR:1');
    await expect(history.disposition(a.repositoryId!, 'PR:1', one.findings[0]!.id, 'dismissed', '', 'reviewer')).rejects.toThrow('reason');
  });
});
