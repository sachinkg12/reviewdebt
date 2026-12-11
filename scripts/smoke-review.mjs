// Offline integration fixture. Scripted output verifies control flow, never model quality.
import { mkdtemp, mkdir, writeFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { analyzeChange, runSemanticReview, collectFindings, FileStateStore, GitRepository, attachReviewHistory, ReviewHistoryRepository } from '@reviewdebt/analysis';
const root = await mkdtemp(join(tmpdir(), 'reviewdebt-workflow-')), state = await mkdtemp(join(tmpdir(), 'reviewdebt-workflow-state-'));
const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' }).trim();
const commit = (message) => { git('add', '.'); git('commit', '-qm', message); return git('rev-parse', 'HEAD'); };
try {
  git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid');
  await mkdir(join(root, 'src/api'), { recursive: true }); await mkdir(join(root, 'src/client')); await mkdir(join(root, 'src/independent'));
  await writeFile(join(root, 'src/api/run.ts'), 'export function run(id: string) { return id; }');
  await writeFile(join(root, 'src/client/call.ts'), "import {run} from '../api/run'; export const call=()=>run('1');");
  await writeFile(join(root, 'package.json'), JSON.stringify({ scripts: { postinstall: 'node -e "require(\'fs\').writeFileSync(\'EXECUTED\',\'bad\')"' } }));
  const base = commit('base');
  await writeFile(join(root, 'src/api/run.ts'), 'export function run(id: string, user: string) { return id+user; }'); const one = commit('required user');
  await writeFile(join(root, 'src/independent/label.ts'), 'export const label="independent";'); const two = commit('unrelated component');
  await writeFile(join(root, 'src/client/call.ts'), "import {run} from '../api/run'; export const call=()=>run('1','user');"); const three = commit('update caller');
  let attempts = 0;
  const provider = { id: 'scripted-workflow-control-flow', explain: async (unit) => {
    attempts++; return { provider: 'scripted-workflow-control-flow', summary: 'Scripted fixture interpretation.', intent: { statement: 'Require a user.', basis: 'author-stated', evidenceIds: ['pr:title'] }, changes: [{ statement: 'Fixture source changes.', evidenceIds: [unit.evidenceIds.find((id) => !id.startsWith('pr:'))] }], effects: [], questions: [], unknowns: ['This scripted output is not a live model assessment.'] };
  } };
  const results = [], repository = new GitRepository(root);
  for (const head of [one, two, three]) {
    const store = new FileStateStore(state), analysis = await analyzeChange(root, base, head, 'Require a user', '', { store });
    analysis.semanticReview = await runSemanticReview(analysis, provider, { store, maxRequests: 60 }); analysis.findingReview = collectFindings(analysis, analysis.semanticReview);
    await attachReviewHistory(analysis, store, 'smoke:PR42', async (previous, current) => await repository.mergeBase(previous, current) === previous);
    const tracked = analysis.history.findings.filter((f) => f.rule === 'source-compatibility:required-argument-added');
    results.push({ head, status: analysis.semanticReview.status, cached: analysis.semanticReview.coverage.cachedResults, lifecycle: tracked.map((f) => f.lifecycle), index: analysis.indexReuse });
    if (head === one) { assert.equal(tracked.length, 1); await new ReviewHistoryRepository(store).disposition(analysis.repositoryId, 'smoke:PR42', tracked[0].id, 'acknowledged', 'Fixture review in progress.', 'fixture-reviewer'); }
    if (head === two) { assert.equal(tracked[0].lifecycle, 'continuing'); assert.equal(tracked[0].disposition.state, 'acknowledged'); assert.ok(analysis.semanticReview.coverage.cachedResults > 0); }
    if (head === three) assert.equal(tracked[0].lifecycle, 'resolved');
  }
  const history = JSON.parse(execFileSync(process.execPath, [resolve('packages/app/dist/index.js'), 'history', '--repo', root, '--state-dir', state, '--scope', 'smoke:PR42'], { encoding: 'utf8' }));
  assert.equal(history.headRef, three); assert.ok(history.findings.some((f) => f.lifecycle === 'resolved'));
  const pruning = JSON.parse(execFileSync(process.execPath, [resolve('packages/app/dist/index.js'), 'state', '--repo', root, '--state-dir', state, '--max-bytes', '0', '--apply'], { encoding: 'utf8' }));
  assert.ok(pruning.protectedBytes > 0); assert.ok(await new ReviewHistoryRepository(new FileStateStore(state)).get(repository.id, 'smoke:PR42'));
  await assert.rejects(access(join(root, 'EXECUTED')));
  console.log(JSON.stringify({ execution: 'scripted-offline', revisions: results, attempts, historyReadableInAnotherProcess: true, historyProtectedByPruning: true, proposedScriptsExecuted: false }, null, 2));
} finally { await rm(root, { recursive: true, force: true }); await rm(state, { recursive: true, force: true }); }
