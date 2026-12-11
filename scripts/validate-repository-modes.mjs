// Read committed Git objects only. No checkout, application execution or model request.
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { inspectRepository, inspectRepositoryHistory, evaluateCases } from '../packages/analysis/dist/index.js';

const repos = process.argv.slice(2).map(path => resolve(path));
if (!repos.length) repos.push(process.cwd());
const git = (repo, ...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd:repo, encoding:'utf8', maxBuffer:10000000 });
const observations = [], cases = [];
for (const [index, repo] of repos.entries()) {
  const { report } = await inspectRepository(repo);
  const ref = git(repo, 'rev-parse', 'HEAD').trim();
  assert.equal(report.target.ref, ref);
  assert.equal('baseRef' in report.target, false);
  const tracked = new Set(git(repo, 'ls-tree', '-r', '--name-only', ref).trim().split('\n'));
  assert(report.inventory.every(file => tracked.has(file.path)));
  let counted = 0;
  for (const file of report.meter.files) {
    const text = git(repo, 'show', `${ref}:${file.path}`);
    const lines = text.length ? text.split('\n').length - Number(text.endsWith('\n')) : 0;
    assert.equal(file.counts.currentSourceLines, lines);
    assert.equal(file.sourceSha256, createHash('sha256').update(text).digest('hex'));
    counted += lines;
  }
  assert.equal(report.meter.counts.currentSourceLines, counted);
  assert.equal(report.meter.score.value, null);
  const { report:history } = await inspectRepositoryHistory(repo, {to:ref, maxCommits:10});
  assert.equal(history.current.meter.counts.currentSourceLines, counted);
  assert(history.commits.length <= 10);
  assert.equal(new Set(history.target.commits).size, history.commits.length);
  observations.push({repository:report.repository.name,ref,files:report.summary.files,currentSourceLines:counted,meter:report.meter.score.status,score:report.meter.score.value,historyCommits:history.commits.length,historyComplete:history.target.complete,independentChecks:['tracked membership','per-file line counts and SHA-256 through git show','current/history population equality'],note:'Checks verify accounting on the selected committed source; they do not validate usefulness, AI authorship, review attention or semantic accuracy.'});
  for (const target of [{kind:'snapshot',ref},{kind:'history',to:ref,maxCommits:10}]) cases.push({id:`repo-${index}-${target.kind}`,repo,target,selection:'Owned-repository convenience sample',split:'development',group:`repo-${index}`,cacheCondition:'cold'});
}
const evaluation = await evaluateCases(cases);
assert.equal(evaluation.execution, 'static-only');
assert.equal(evaluation.failures.length, 0);
assert.equal(evaluation.results.length, cases.length);
const directory = resolve('build/repository-validation');
await mkdir(directory,{recursive:true});
await writeFile(resolve(directory,'real-repository-validation.json'),JSON.stringify({version:1,observedAt:new Date().toISOString(),observations,evaluation},null,2)+'\n');
console.log(JSON.stringify({observations,evaluationCases:evaluation.results.length},null,2));
