/** Synthetic retrieval regression, not a model-quality or reviewer-time experiment. */
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir,cpus} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {analyzeChange,defaultContextRetriever} from '@reviewdebt/analysis';
const padding=(n)=>Array.from({length:n},(_,i)=>`// Unrelated padding ${i}`).join('\n')+'\n';
const graphqlPadding=Array.from({length:1600},(_,i)=>`# Unrelated schema comment ${i}`).join('\n')+'\n';
const cases=[
 {id:'required-argument',question:'Explain the new region argument and affected checkout',before:{'src/api.ts':padding(2200)+'export function pay(id: string) { return id; }\n','src/checkout.ts':"import {pay} from './api';\nexport const checkout=()=>pay('1');\n"},after:{'src/api.ts':padding(2200)+'export function pay(id: string, region: string) { return id+region; }\n'},expected:[['src/api.ts','before',2201],['src/api.ts','after',2201],['src/checkout.ts','after',2]]},
 {id:'removed-null-guard',question:'Explain the removed null guard and the value assumption',before:{'src/value.ts':padding(1800)+'export function read(value: string | null) {\n if(value===null) throw new Error("missing");\n return value.trim();\n}\n'},after:{'src/value.ts':padding(1800)+'export function read(value: string | null) {\n return value.trim();\n}\n'},expected:[['src/value.ts','before',1802],['src/value.ts','after',1802]]},
 {id:'unchanged-deep-caller',question:'Which unchanged caller needs another argument?',before:{'src/api.ts':'export function pay(id: string) { return id; }\n','src/client.ts':"import {pay} from './api';\n"+padding(2400)+"export function client(){ return pay('1'); }\n"},after:{'src/api.ts':'export function pay(id: string, region: string) { return id+region; }\n'},expected:[['src/client.ts','after',2402],['src/api.ts','after',1]]},
 {id:'graphql-required-input',question:'What is the payment region contract change?',before:{'schema/payments.graphql':graphqlPadding+'type Query { payment(id: ID): Payment }\ntype Payment { id: ID! }\n'},after:{'schema/payments.graphql':graphqlPadding+'type Query { payment(id: ID, region: String!): Payment }\ntype Payment { id: ID! }\n'},expected:[['schema/payments.graphql','before',1601],['schema/payments.graphql','after',1601]]},
 {id:'protobuf-field-type',question:'Explain the changed balance field type',before:{'schema/payments.proto':padding(1700)+'syntax = "proto2";\nmessage Payment { optional int32 balance=1; }\n'},after:{'schema/payments.proto':padding(1700)+'syntax = "proto2";\nmessage Payment { optional int64 balance=1; }\n'},expected:[['schema/payments.proto','before',1702],['schema/payments.proto','after',1702]]},
 {id:'route-removal',question:'What happened to the declared payments route?',before:{'src/service.ts':padding(1400)+"app.get('/payments', handler);\n"},after:{'src/service.ts':padding(1400)+"app.get('/health', handler);\n"},expected:[['src/service.ts','before',1401],['src/service.ts','after',1401]]},
 {id:'renamed-source',question:'Explain the renamed payment declaration',before:{'src/old.ts':padding(1500)+'export function payment(){ return 1; }\n'},after:{'src/new.ts':padding(1500)+'export function payment(){ return 1; }\n'},remove:['src/old.ts'],expected:[['src/old.ts','before',1501],['src/new.ts','after',1501]]},
 {id:'question-term-deep-constant',question:'Explain TOKEN_LIMIT in src/handler.ts',before:{'src/handler.ts':padding(2000)+'export const TOKEN_LIMIT = 123;\nexport const release=1;\n'},after:{'src/handler.ts':padding(2000)+'export const TOKEN_LIMIT = 123;\nexport const release=2;\n'},expected:[['src/handler.ts','after',2001]]}
];
const directory=await mkdtemp(join(tmpdir(),'reviewdebt-context-benchmark-')), results=[];
try{
 for(const sample of cases){
  const repo=join(directory,sample.id);await mkdir(repo);const git=(...args)=>{const result=spawnSync('git',['-c','core.hooksPath=/dev/null',...args],{cwd:repo,encoding:'utf8'});if(result.status)throw new Error('Fixture Git operation failed.');return result.stdout.trim();};
  git('init','-q');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');
  const files=async(values)=>{for(const[path,text]of Object.entries(values)){await mkdir(dirname(join(repo,path)),{recursive:true});await writeFile(join(repo,path),text);}};
  await files(sample.before);git('add','.');git('-c','commit.gpgsign=false','commit','-qm','before');const base=git('rev-parse','HEAD');
  for(const path of sample.remove||[])await rm(join(repo,path));await files(sample.after);git('add','-A');git('-c','commit.gpgsign=false','commit','-qm','after');
  const started=performance.now(),analysis=await analyzeChange(repo,base,'HEAD',sample.id),retrieved=defaultContextRetriever.retrieve(analysis,sample.question,new Set(),'pr',8),elapsedMs=performance.now()-started;
  const sourceBytes=retrieved.excerpts.reduce((n,e)=>n+Buffer.byteLength(e.text),0);let remaining=sourceBytes;const prefix=[];
  for(const file of [...analysis.files].sort((a,b)=>a.path.localeCompare(b.path)))for(const side of ['after','before']){
   if(file[side]===undefined||remaining<=0||prefix.length>=8)continue;const maximum=Math.min(5000,remaining);let text='';for(const char of file[side]){if(Buffer.byteLength(text)+Buffer.byteLength(char)>maximum)break;text+=char;}remaining-=Buffer.byteLength(text);prefix.push({path:side==='before'?file.previousPath??file.path:file.path,side,text,startLine:1,endLine:text.split('\n').length});
  }
  const expected=sample.expected.map(([path,side,line])=>({path,side,line,text:(side==='before'?sample.before[path]:sample.after[path]??sample.before[path]).split('\n')[line-1]}));
  const hits=(excerpts)=>expected.filter((target)=>excerpts.some((excerpt)=>excerpt.path===target.path&&excerpt.side===target.side&&target.line>=excerpt.startLine&&target.line<=excerpt.endLine&&excerpt.text.split('\n')[target.line-excerpt.startLine]===target.text)).length;
  results.push({id:sample.id,expectedSourceLocations:expected.map(({path,side,line})=>({path,side,line})),targets:expected.length,evidenceHits:hits(retrieved.excerpts),prefixHits:hits(prefix),evidenceSourceBytes:sourceBytes,prefixSourceBytes:prefix.reduce((n,e)=>n+Buffer.byteLength(e.text),0),evidenceExcerpts:retrieved.excerpts.length,elapsedMs:Math.round(elapsedMs),omissionWarnings:retrieved.warnings.length});
 }
 const targets=results.reduce((n,r)=>n+r.targets,0),evidence=results.reduce((n,r)=>n+r.evidenceHits,0),prefix=results.reduce((n,r)=>n+r.prefixHits,0);
 const report={date:new Date().toISOString(),kind:'synthetic source-location retrieval regression',node:process.versions.node,cpu:cpus()[0]?.model,cases:results,aggregate:{cases:results.length,targets,evidenceHits:evidence,prefixHits:prefix,evidenceLocationRecall:evidence/targets,prefixLocationRecall:prefix/targets},modelRequests:0,providerSpendUsd:0,humanQualityJudgments:0,limits:['Cases intentionally test deep source/call/contract locations; this is not a representative PR sample.','Both methods have the same maximum admitted source-byte budget and 8-excerpt cap; provider framing/inference is not measured.','The prefix baseline is a regression comparator, not the strongest competing retrieval system.','Source availability does not verify generated interpretations, defects or saved review time.']};
 const out=process.argv.indexOf('--out');if(out>=0){if(!process.argv[out+1])throw new Error('Provide --out path.');const path=resolve(process.argv[out+1]);await mkdir(dirname(path),{recursive:true});await writeFile(path,JSON.stringify(report,null,2)+'\n');}
 console.log(JSON.stringify(report,null,2));
 if(evidence<targets)process.exitCode=1;
}finally{await rm(directory,{recursive:true,force:true});}
