import {describe,it,expect,vi} from 'vitest';
import {analysis,answer} from './helpers.js';
import {runSemanticReview} from '../semantic-review.js';
import {makeConfiguredProvider} from '../adapters/providers/index.js';
import {defaultSourcePolicy} from '../adapters/git/repository.js';
import {assertReviewRequestSharing,sourceSharingFromEnvironment} from '../domain/source-policy.js';
import {unitCacheKey} from '../application/cache.js';
describe('the same sharing boundary for one-time reviews and chat',()=>{
 it('excludes sensitive data/config paths while retaining ordinary credential adapter source',()=>{
  for(const path of ['config/credentials.json','.ssh/config.json','.reviewdebt-private/state.json','.env','keys/private.pem'])expect(defaultSourcePolicy.exclude(path)).toBe(true);
  expect(defaultSourcePolicy.exclude('src/credentials.ts')).toBe(false);
  expect(sourceSharingFromEnvironment({REVIEWDEBT_DENIED_PATHS:'["private"]',REVIEWDEBT_CHAT_DENIED_PATHS:'["old-private"]'}).deniedPaths).toEqual(['private','old-private']);
 });
 it('rejects blocked source and known credential material before a model attempt, including cached interpretations',async()=>{
  const a=analysis({'src/x.ts':'export const x=0;'},{'src/x.ts':'export const x=1;'}),provider={id:'scripted',sourceSharingPolicy:{deniedPaths:['src']},explain:vi.fn(async(u)=>answer(u))},cache=new Map();
  for(const unit of a.plan.units)cache.set(unitCacheKey(a,unit,provider.id,2000),answer(unit));
  const result=await runSemanticReview(a,provider,{cache});expect(provider.explain).not.toHaveBeenCalled();expect(result.accounting!.requests).toBe(0);expect(result.status).not.toBe('complete');expect(result.failures.some((failure)=>failure.reason.includes('sharing policy'))).toBe(true);
  const unit={...a.plan.units[0]!,payload:'-----BEGIN PRIVATE KEY-----'};expect(()=>assertReviewRequestSharing(unit)).toThrow('credential');
  expect(unitCacheKey(a,a.plan.units[0]!,provider.id,2000,{deniedPaths:['private']})).not.toBe(unitCacheKey(a,a.plan.units[0]!,provider.id,2000));
 });
 it('blocks redirects/insecure destinations and reads bounded report responses through the same HTTP boundary',async()=>{
  const a=analysis({'src/x.ts':'export const x=0;'},{'src/x.ts':'export const x=1;'}),unit={...a.plan.units[0]!,evidenceIds:[...a.plan.units[0]!.evidenceIds,'pr:title']},request=vi.fn(async()=>new Response(JSON.stringify({output:[{content:[{type:'output_text',text:JSON.stringify(answer(unit))}]}]})));
  const provider=makeConfiguredProvider({id:'openai',model:'fixture',apiKey:'fixture-secret'},undefined,request);await provider.explain(unit);expect((request.mock.calls[0]![1]as RequestInit).redirect).toBe('error');
  expect(()=>makeConfiguredProvider({id:'local',model:'fixture',endpoint:'http://external.example/v1'})).toThrow();
  const oversized=makeConfiguredProvider({id:'openai',model:'fixture',apiKey:'fixture-secret'},undefined,async()=>new Response('x'.repeat(200001)));await expect(oversized.explain(unit)).rejects.toThrow('bounded');
  const secret={...unit,payload:'-----BEGIN PRIVATE KEY-----'};request.mockClear();await expect(provider.explain(secret)).rejects.toThrow('credential');expect(request).not.toHaveBeenCalled();
 });
});
