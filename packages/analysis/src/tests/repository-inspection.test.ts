import { execFileSync } from 'node:child_process';
import { mkdtemp, writeFile, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { inspectRepository, inspectRepositoryHistory, RepositoryObservations, MemoryStateStore, trackReviewDebt, analyzeChange, repositoryAnalyzers } from '../index.js';
async function repo(){const root=await mkdtemp(join(tmpdir(),'reviewdebt-inspect-'));const git=(...args:string[])=>execFileSync('git',['-c','core.hooksPath=/dev/null','-c','commit.gpgsign=false',...args],{cwd:root,encoding:'utf8'}).trim();git('init','-q');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');await mkdir(join(root,'src'));await writeFile(join(root,'src/a.ts'),'export function a() {\n return 1;\n}\n');await writeFile(join(root,'src/a_test.go'),'package example\n');await writeFile(join(root,'.env'),'SECRET_MUST_NOT_BE_READ=1\n');await writeFile(join(root,'README.md'),'# Example\n');git('add','.');git('commit','-qm','root');return{root,git};}
describe('repository analysis without a pull request',()=>{
 it('uses first-parent merges and retains rename/revert activity without inventing current additions',async()=>{
  const t=await repo();try{const main=t.git('branch','--show-current');t.git('checkout','-qb','feature');await writeFile(join(t.root,'src/b.ts'),'export const b=1;\n');t.git('add','.');t.git('commit','-qm','branch source');const side=t.git('rev-parse','HEAD');t.git('checkout','-q',main);await writeFile(join(t.root,'src/a.ts'),'export function a() {\n return 2;\n}\n');t.git('add','.');t.git('commit','-qm','main source');const firstParent=t.git('rev-parse','HEAD');t.git('merge','--no-ff','-qm','merge source','feature');const merge=t.git('rev-parse','HEAD');t.git('mv','src/b.ts','src/renamed.ts');t.git('commit','-qm','rename');t.git('revert','--no-edit','HEAD');
   const {report}=await inspectRepositoryHistory(t.root);expect(report.target.commits).not.toContain(side);expect(report.commits.find(commit=>commit.ref===merge)!.parentRef).toBe(firstParent);expect(report.commits.find(commit=>commit.ref===merge)!.sourceAddedLines).toBe(1);expect(report.commits.at(-1)!.changes[0]!).toMatchObject({status:'renamed',previousPath:'src/renamed.ts',path:'src/b.ts',addedLines:0});expect(report.current.meter.counts.currentSourceLines).toBe(4);expect(report.activity.sourceAddedLines).toBe(5);
  }finally{await rm(t.root,{recursive:true,force:true});}
 });
 it('uses trusted test roots consistently and accepts an added current-source analyzer',async()=>{
  const t=await repo();try{await mkdir(join(t.root,'checks'));await writeFile(join(t.root,'checks/sample.ts'),'export const test=1;\n');await writeFile(join(t.root,'.reviewdebt.graph.json'),JSON.stringify({testRoots:['checks']}));t.git('add','.');t.git('commit','-qm','configured tests');const base=t.git('rev-parse','HEAD');await writeFile(join(t.root,'checks/sample.ts'),'export const test=2;\n');t.git('add','.');t.git('commit','-qm','test update');
   const analyzers=repositoryAnalyzers().register({id:'custom',version:'1',targets:['snapshot'],analyze:()=>({status:'complete',note:'Custom inventory check.'})});const {report}=await inspectRepository(t.root,{analyzers});expect(report.summary.testFiles).toBe(2);expect(report.meter.files.some(file=>file.path==='checks/sample.ts')).toBe(false);expect(report.checks.find(check=>check.id==='custom')!.status).toBe('complete');
   const change=await analyzeChange(t.root,base,'HEAD');expect(change.sourceClassification?.testRoots).toEqual(['checks']);expect(trackReviewDebt(change,{scope:'local'}).counts.addedSourceLines).toBe(0);
  }finally{await rm(t.root,{recursive:true,force:true});}
 });
 it('marks shallow boundaries unknown instead of treating them as root additions',async()=>{
  const t=await repo(),clone=await mkdtemp(join(tmpdir(),'reviewdebt-shallow-'));try{await writeFile(join(t.root,'src/a.ts'),'export const newer=1;\n');t.git('add','.');t.git('commit','-qm','second');execFileSync('git',['-c','core.hooksPath=/dev/null','clone','--quiet','--depth=1','file://'+t.root,clone]);const {report}=await inspectRepositoryHistory(clone);expect(report.target.complete).toBe(false);expect(report.commits[0]!.boundary).toBe('shallow');expect(report.commits[0]!.parentRef).not.toBeNull();expect(report.activity.sourceAddedLines).toBe(0);expect(report.current.meter.counts.currentSourceLines).toBe(1);
  }finally{await rm(t.root,{recursive:true,force:true});await rm(clone,{recursive:true,force:true});}
 });
 it('inspects a one-commit repository with no base or token, preserves current-source units and excludes private source',async()=>{
  const t=await repo();try{const {report,view}=await inspectRepository(t.root);
   expect(report.target.kind).toBe('snapshot');expect(report.target.ref).toBe(t.git('rev-parse','HEAD'));expect('baseRef'in report.target).toBe(false);
   expect(report.summary).toMatchObject({files:3,sourceFiles:1,testFiles:1});expect(report.meter.counts.currentSourceLines).toBe(3);expect('addedSourceLines'in report.meter.counts).toBe(false);
   expect(report.meter.score.value).toBeNull();expect(report.checks.find(check=>check.id==='change-only-checks')!.status).toBe('not-applicable');
   expect(report.graph.nodes.filter(node=>node.kind==='file'||node.kind==='test').every(node=>node.change==='unchanged'&&node.addedLines===0)).toBe(true);
   expect(JSON.stringify(report)).not.toContain('SECRET_MUST_NOT_BE_READ');expect(JSON.stringify(report)).not.toContain('return 1');expect(view.files.find(file=>file.path==='src/a.ts')!.after).toContain('return 1');
   expect(()=>trackReviewDebt(view,{scope:'wrong'})).toThrow('current-source');
  }finally{await rm(t.root,{recursive:true,force:true});}
 });
 it('includes direct commits and root history while keeping churn separate from the current inventory',async()=>{
  const t=await repo();try{const first=t.git('rev-parse','HEAD');await writeFile(join(t.root,'src/a.ts'),'export function a() {\n return 2;\n}\n');t.git('add','src/a.ts');t.git('commit','-qm','direct update');
   const one=await inspectRepositoryHistory(t.root,{from:first});expect(one.report.commits).toHaveLength(1);expect(one.report.commits[0]!.sourceAddedLines).toBe(1);expect(one.report.current.meter.counts.currentSourceLines).toBe(3);
   const all=await inspectRepositoryHistory(t.root);expect(all.report.commits).toHaveLength(2);expect(all.report.commits[0]!.parentRef).toBeNull();expect(all.report.target.policy).toBe('first-parent-v1');
   const limited=await inspectRepositoryHistory(t.root,{maxCommits:1});expect(limited.report.target.complete).toBe(false);expect(limited.report.commits).toHaveLength(1);expect(limited.report.current.target.ref).toBe(t.git('rev-parse','HEAD'));expect(limited.view.id).not.toBe(all.view.id);expect(limited.report.target.window?.maxCommits).toBe(1);
  }finally{await rm(t.root,{recursive:true,force:true});}
 });
 it('records current-source observations idempotently with explicit retention',async()=>{
  const t=await repo();try{const {report}=await inspectRepository(t.root);const store=new RepositoryObservations(new MemoryStateStore(),1);await store.record(report,'snapshot:HEAD',0);await store.record({...report,observedAt:new Date().toISOString()},'snapshot:HEAD',1);expect((await store.get(report.repository.id)).generation).toBe(1);
   await writeFile(join(t.root,'src/b.ts'),'export const b=1;\n');t.git('add','src/b.ts');t.git('commit','-qm','another source');const second=(await inspectRepository(t.root)).report;await store.record(second,'snapshot:HEAD',1);const saved=await store.get(report.repository.id);expect(saved.entries).toHaveLength(1);expect(saved.omitted).toBe(1);expect(saved.entries[0]!.counts.currentSourceLines).toBe(4);expect(JSON.stringify(saved)).not.toContain('export const');
  }finally{await rm(t.root,{recursive:true,force:true});}
 });
});
