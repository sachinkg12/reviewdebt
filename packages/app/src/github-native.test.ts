import { describe, it, expect, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { reportZip } from '../../../scripts/test-fixtures/report-zip.mjs';
import { PassThrough } from 'node:stream';
import { GitHubPullRequests, parsePullRequestUrl, trackReviewDebt } from '@reviewdebt/analysis';
import { ReviewWorkspace } from './workspace.js';
import { ReviewViewController } from './review-views.js';
import { NativeReviewEndpoint, NativeMessageDecoder, encodeNativeMessage, nativeResultFrames, runNativeHost, assertNativeOrigin } from './native.js';
import { keychainEnvironment } from './credentials.js';

const base = 'a'.repeat(40), head = 'b'.repeat(40), merge = 'c'.repeat(40), url = 'https://github.com/example/app/pull/42';
const blobHash = (text: string) => createHash('sha1').update(`blob ${Buffer.byteLength(text)}\0`).update(text).digest('hex');
function githubFixture(options: { fork?: boolean; truncated?: boolean } = {}) {
  let currentHead = head,state:'open'|'closed'='open'; const calls: { path: string; init: RequestInit }[] = [], contents = new Map<string, string>();
  const before = { 'src/pay.ts': 'export function pay(id: string) { return id; }\n', 'src/call.ts': "import {pay} from './pay'; export const run=()=>pay('1');\n", '.env': 'DO_NOT_READ' }, after = { ...before, 'src/pay.ts': 'export function pay(id: string, user: string) { return id+user; }\n' };
  for (const text of [...Object.values(before), ...Object.values(after)]) contents.set(blobHash(text), text);
  const info = () => ({ state,merged:false,title: 'Require user at payment boundary', body: 'Fixture PR.', changed_files: 1, base: { sha: base, repo: { full_name: 'example/app' } }, head: { sha: currentHead, repo: { full_name: options.fork ? 'contributor/app' : 'example/app' } } });
  const request = vi.fn(async (value: string | URL | Request, init: RequestInit = {}) => {
    const parsed = new URL(String(value)), path = parsed.pathname + parsed.search; calls.push({ path, init });
    let result: unknown;
    if (path === '/repos/example/app/pulls/42') result = info();
    else if (path.startsWith('/repos/example/app/compare/')) result = { merge_base_commit: { sha: merge }, status: 'ahead' };
    else if (path.includes('/pulls/42/files?')) result = [{ filename: 'src/pay.ts', status: 'modified', additions: 1, deletions: 1, patch: '@@ -1 +1 @@\n-export function pay(id: string) { return id; }\n+export function pay(id: string, user: string) { return id+user; }' }];
    else if (path.includes('/git/trees/')) { const revision = path.split('/git/trees/')[1]!.split('?')[0], files = revision === currentHead ? after : before; result = { tree: Object.entries(files).map(([path, text]) => ({ path, sha: blobHash(text), size: Buffer.byteLength(text), type: 'blob', mode: '100644' })), truncated: options.truncated ?? false }; }
    else if (path.includes('/git/blobs/')) { const sha = path.split('/git/blobs/')[1]!, text = contents.get(sha); result = { sha, size: Buffer.byteLength(text!), encoding: 'base64', content: Buffer.from(text!).toString('base64') }; }
    else return new Response('{}', { status: 404 });
    return new Response(JSON.stringify(result));
  });
  return { request, calls, changeHead: () => { currentHead = 'd'.repeat(40); }, lifecycle:(value:'open'|'closed')=>{state=value;}, before, after };
}
describe('GitHub PR loading and native companion boundaries', () => {
  it('records current platform closure and reopening even when the head is unchanged',async()=>{
    const fixture=githubFixture(),workspace=new ReviewWorkspace('/fixture',{environment:{},github:{allowedRepositories:['example/app']},githubRequest:fixture.request});
    try{const a=(await workspace.loadPullRequest(url)).analysis,views=new ReviewViewController(workspace),data={analysisId:a.id,record:true};
      expect((await views.dispatch('tracking',data)as any).history.openScopes).toBe(1);fixture.lifecycle('closed');const closed=await views.dispatch('tracking',data)as any;expect(closed.snapshot.state).toBe('closed');expect(closed.history.openScopes).toBe(0);fixture.lifecycle('open');expect((await views.dispatch('tracking',data)as any).history.openScopes).toBe(1);
    }finally{workspace.close();}
  });
  it('automatically acquires a configured matching report and current-head check observations', async () => {
    const fixture=githubFixture(), first=new ReviewWorkspace('/fixture',{environment:{},github:{allowedRepositories:['example/app']},githubRequest:fixture.request});const loaded=await first.loadPullRequest(url), report=structuredClone(loaded.analysis);
    report.semanticReview={explanation:{provider:'scripted',summary:'A matching prior interpretation.',changes:[{statement:'Changed interface.',evidenceIds:['file:src/pay.ts']}],questions:[],unknowns:[]}} as never;
    const archive=reportZip([{name:'reviewdebt-analysis.json',text:JSON.stringify(report)}]), digest='sha256:'+createHash('sha256').update(archive).digest('hex');
    const request=vi.fn(async(value:string|URL|Request,init?:RequestInit)=>{const path=new URL(String(value)).pathname;if(path.endsWith('/actions/runs'))return new Response(JSON.stringify({workflow_runs:[{id:7,path:'.github/workflows/reviewdebt.yml',head_sha:head,event:'pull_request',status:'completed',conclusion:'success',repository:{full_name:'example/app'},head_repository:{full_name:'example/app'},pull_requests:[{number:42}]}]}));if(path.endsWith('/runs/7/artifacts'))return new Response(JSON.stringify({artifacts:[{id:9,name:'reviewdebt-report',expired:false,size_in_bytes:archive.length,digest,workflow_run:{id:7,head_sha:head}}]}));if(path.endsWith('/artifacts/9/zip'))return new Response(archive);if(path.endsWith('/check-runs'))return new Response(JSON.stringify({total_count:2,check_runs:[{name:'Fixture checks',status:'completed',conclusion:'success',head_sha:head},{name:'Stale check',status:'completed',conclusion:'success',head_sha:base}]}));return fixture.request(value,init);});
    const workspace=new ReviewWorkspace('/fixture',{environment:{},github:{allowedRepositories:['example/app']},githubRequest:request,reportPolicy:{workflow:'.github/workflows/reviewdebt.yml',artifact:'reviewdebt-report',filename:'reviewdebt-analysis.json'}}), result=await workspace.loadPullRequest(url);
    expect(result.reportStatus).toContain('Reused');expect(result.analysis.importedReview!.explanation.summary).toBe('A matching prior interpretation.');expect(result.analysis.importedReview!.note).toContain('digest');expect(result.analysis.semanticReview).toBeUndefined();expect(result.analysis.validationEvidence!.checks.map((c)=>c.name)).toEqual(['Fixture checks']);
    const invalid=new ReviewWorkspace('/fixture',{environment:{REVIEWDEBT_GITHUB_REPORT_WORKFLOW:'../untrusted.yml'},github:{allowedRepositories:['example/app']},githubRequest:fixture.request});expect((await invalid.loadPullRequest(url)).reportStatus).toContain('policy is invalid');
  });
  it('preserves decisions on a successor PR head and refuses an old-head decision',async()=>{
    const fixture=githubFixture(), workspace=new ReviewWorkspace('/fixture',{environment:{},github:{allowedRepositories:['example/app']},githubRequest:fixture.request}), first=(await workspace.loadPullRequest(url)).analysis, finding=first.history!.findings[0]!;
    await workspace.decision(first,{findingId:finding.id,state:'acknowledged',reviewer:'Reviewer',reason:'Inspected this source.'});fixture.changeHead();const next=(await workspace.loadPullRequest(url)).analysis;
    expect(next.history!.findings.find((f)=>f.id===finding.id)!.disposition.state).toBe('acknowledged');expect(next.history!.findings.find((f)=>f.id===finding.id)!.lifecycle).toBe('continuing');await expect(workspace.decision(first,{findingId:finding.id,state:'dismissed',reviewer:'Reviewer',reason:'Old view'})).rejects.toThrow('new head/base');
  });

  it('retains pinned source after an identity-refresh rate limit and blocks model preparation', async () => {
    const fixture=githubFixture();let metadata=0;const request=async(value:string|URL|Request,init?:RequestInit)=>{const path=new URL(String(value)).pathname;if(path.endsWith('/pulls/42')&&++metadata>1)return new Response('{}',{status:403,headers:{'x-ratelimit-remaining':'0'}});return fixture.request(value,init);};
    const workspace=new ReviewWorkspace('/fixture',{environment:{},github:{allowedRepositories:['example/app']},githubRequest:request}), loaded=await workspace.loadPullRequest(url);
    expect(loaded.analysis.files.some((file)=>file.path==='src/pay.ts')).toBe(true);expect(loaded.analysis.revisionStatus!.state).toBe('unverified');expect(loaded.analysis.attention!.incomplete).toBe(true);expect(loaded.analysis.history).toBeUndefined();await expect(workspace.current(loaded.analysis)).rejects.toThrow('rate limit');
  });
  it('does no acquisition until explicit load, checks the allowlist and analyzes a fork at its exact commits', async () => {
    const fixture = githubFixture({ fork: true }), workspace = new ReviewWorkspace('/fixture', { environment: {}, github: { allowedRepositories: ['example/app'], token: 'fixture-secret' }, githubRequest: fixture.request });
    expect(fixture.calls).toHaveLength(0);
    const loaded = await workspace.loadPullRequest(url); expect(loaded.analysis.graph.baseRef).toBe(merge); expect(loaded.analysis.graph.headRef).toBe(head); expect(loaded.analysis.findingReview!.findings.some((f) => f.statement.includes('requires 2'))).toBe(true);
    expect(fixture.calls.some((c) => c.path.startsWith('/repos/contributor/app/git/trees/'))).toBe(true);
    expect(fixture.calls.every((c) => c.init.method === 'GET' && c.init.redirect === 'error')).toBe(true);
    expect(JSON.stringify(workspace.publicAnalysis(loaded.analysis))).not.toContain('fixture-secret');
    const count = fixture.calls.length; await expect(workspace.loadPullRequest('https://github.com/not-approved/app/pull/42')).rejects.toThrow('allowlist'); expect(fixture.calls).toHaveLength(count);
    fixture.changeHead(); await expect(workspace.current(loaded.analysis)).rejects.toThrow('new head/base');
  });
  it('reports partial remote trees and validates supplied Action interpretations before reuse', async () => {
    const fixture = githubFixture({ truncated: true }), workspace = new ReviewWorkspace('/fixture', { environment: {}, github: { allowedRepositories: ['example/app'] }, githubRequest: fixture.request });
    const { analysis } = await workspace.loadPullRequest(url); expect(analysis.sourceCoverage!.after.omitted.some((s) => s.reason.includes('total eligible'))).toBe(true);
    const report = structuredClone(analysis); report.semanticReview = { explanation: { provider: 'scripted', summary: 'An earlier explanation.', changes: [{ statement: 'Changed interface.', evidenceIds: ['file:src/pay.ts'] }], questions: [], unknowns: [] } } as never;
    expect(workspace.importReport(analysis, report)).toContain('Reused'); expect(analysis.importedReview!.explanation.summary).toBe('An earlier explanation.'); expect(analysis.semanticReview).toBeUndefined();
    report.graph.headRef = base; expect(workspace.importReport(analysis, report)).toContain('not reused');
  });
  it('rejects invalid URL destinations, excess source limits and denied source endpoints without following redirects', async () => {
    for (const value of ['http://github.com/example/app/pull/42', 'https://github.com.evil.test/example/app/pull/42', 'https://token@github.com/example/app/pull/42', 'https://github.com/example/app/issues/42']) expect(() => parsePullRequestUrl(value)).toThrow();
    expect(() => new GitHubPullRequests({ allowedRepositories: ['example/app'], maxFiles: -1 })).toThrow('limits');
    const request = vi.fn(async () => new Response('{}', { status: 403 })), api = new GitHubPullRequests({ allowedRepositories: ['example/app'] }, request);
    await expect(api.info(url)).rejects.toThrow('403'); expect(request).toHaveBeenCalledTimes(1);
  });
  it('imports tracking with models disabled, binds its scope to the PR and isolates an invalid explanation',async()=>{
    const fixture=githubFixture(),workspace=new ReviewWorkspace('/fixture',{environment:{},github:{allowedRepositories:['example/app']},githubRequest:fixture.request});
    try{const analysis=(await workspace.loadPullRequest(url)).analysis,report=structuredClone(analysis);report.tracking=trackReviewDebt(analysis,{scope:'artifact-selected-scope'});
      report.semanticReview={explanation:{provider:'scripted',summary:'Invalid references',changes:[{statement:'Something',evidenceIds:['not-an-evidence-id']}],questions:[],unknowns:[]}}as never;
      const status=workspace.importReport(analysis,report);expect(status).toContain('Recomputed matching tracking');expect(status).toContain('model explanation had invalid');expect(analysis.importedReview).toBeUndefined();expect(analysis.tracking!.scope).toBe('github:example/app#42');
      report.tracking.counts.aiLines++;expect(workspace.importReport(analysis,report)).toContain('Tracking evidence did not match');
    }finally{workspace.close();}
  });
  it('requires native read consent before contacting GitHub and keeps current-head guards on questions', async () => {
    const fixture = githubFixture(), endpoint = new NativeReviewEndpoint('/fixture', { environment: {}, github: { allowedRepositories: ['example/app'] }, githubRequest: fixture.request,
      conversationProvider: () => ({ id: 'scripted/model', destination: 'offline fixture', answer: async () => ({ answer: 'Fixture', citations: [], unknowns: [] }) }) });
    await endpoint.dispatch({ id: 'status', operation: 'status', data: {} }); expect(fixture.calls).toHaveLength(0);
    await expect(endpoint.dispatch({ id: 'load', operation: 'load-pr', data: { url } })).rejects.toThrow('Confirm'); expect(fixture.calls).toHaveLength(0);
    const loaded = await endpoint.dispatch({ id: 'load', operation: 'load-pr', data: { url, readConsent: true } }), analysisId = (loaded.result as { analysis: { id: string } }).analysis.id;
    const created = await endpoint.dispatch({ id: 'create', operation: 'chat', data: { operation: 'create', analysisId, provider: 'scripted' } }), conversationId = (created.result as { id: string }).id;
    fixture.changeHead(); await expect(endpoint.dispatch({ id: 'prepare', operation: 'chat', data: { operation: 'prepare', analysisId, conversationId, question: 'Why?' } })).rejects.toThrow('new head/base'); endpoint.close();
  });
  it('labels a valid old-source answer outdated when a new commit arrives during inference', async () => {
    const fixture=githubFixture(),endpoint=new NativeReviewEndpoint('/fixture',{environment:{},github:{allowedRepositories:['example/app']},githubRequest:fixture.request,conversationProvider:()=>({id:'scripted/model',destination:'offline fixture',answer:async()=>{fixture.changeHead();return{answer:'Answer about the pinned earlier file.',citations:[],unknowns:[]};}})});
    try {const load=await endpoint.dispatch({id:'load',operation:'load-pr',data:{url,readConsent:true}}),analysisId=(load.result as any).analysis.id,created=await endpoint.dispatch({id:'create',operation:'chat',data:{operation:'create',analysisId,provider:'scripted'}}),conversationId=(created.result as any).id;
      const preview=await endpoint.dispatch({id:'prepare',operation:'chat',data:{operation:'prepare',analysisId,conversationId,question:'Explain this file',mode:'selected',attachments:[{kind:'file',path:'src/pay.ts',side:'after'}]}}),sent=await endpoint.dispatch({id:'send',operation:'chat',data:{operation:'send',analysisId,previewId:(preview.result as any).id,consent:true}});
      expect((sent.result as any).turns[0].status).toBe('complete');expect((sent.result as any).binding.headRef).toBe(head);expect((sent.result as any).sourceStatus.state).toBe('outdated');
    }finally{endpoint.close();}
  });
  it('decodes fragmented UTF-8 messages, rejects invalid frames and bounds/chunks large results', () => {
    const messages: unknown[] = [], decoder = new NativeMessageDecoder((value) => messages.push(value)), frame = encodeNativeMessage({ id: 'fixture', text: '世界🌎' });
    for (const byte of frame) decoder.push(Buffer.from([byte])); decoder.finish(); expect(messages).toEqual([{ id: 'fixture', text: '世界🌎' }]);
    expect(() => new NativeMessageDecoder(() => {}).push(Buffer.from([255, 255, 255, 255]))).toThrow('oversized');
    const frames = nativeResultFrames('large', { text: '世界🌎'.repeat(150000) }), results: { type: string; chunk?: string }[] = [], receiver = new NativeMessageDecoder((value) => results.push(value as never));
    for (const part of frames) { expect(part.length).toBeLessThanOrEqual(1000004); receiver.push(part); } receiver.finish(); expect(results.at(-1)!.type).toBe('end'); const restored = JSON.parse(results.filter((r) => r.type === 'chunk').map((r) => r.chunk).join('')); expect(restored.result.text.length).toBe('世界🌎'.length * 150000);
    expect(() => assertNativeOrigin('chrome-extension://' + 'a'.repeat(32) + '/', 'b'.repeat(32))).toThrow(); expect(() => assertNativeOrigin('chrome-extension://' + 'a'.repeat(32) + '/', 'a'.repeat(32))).not.toThrow();
  });
  it('serves native status through actual framed streams without leaking non-protocol stdout', async () => {
    const input = new PassThrough(), output = new PassThrough(), frames: unknown[] = [], decoder = new NativeMessageDecoder((value) => frames.push(value)); output.on('data', (chunk) => decoder.push(chunk));
    const running = runNativeHost(new NativeReviewEndpoint('/fixture', { environment: {} }), input, output); input.write(encodeNativeMessage({ id: 'status', operation: 'status', data: {} }));
    await vi.waitFor(() => expect(frames).toHaveLength(1)); expect((frames[0] as { type: string }).type).toBe('result'); input.end(); await running; decoder.finish();
  });
  it('never reads OS credentials unless enabled and uses only fixed service account names', async () => {
    const read = vi.fn(async () => 'fixture-secret'); await keychainEnvironment({}, read); expect(read).not.toHaveBeenCalled();
    if (process.platform === 'darwin') { const env = await keychainEnvironment({ REVIEWDEBT_USE_KEYCHAIN: 'true' }, read); expect(env.OPENAI_API_KEY).toBe('fixture-secret'); expect(read.mock.calls.map(([account]) => account)).toEqual(['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'REVIEWDEBT_GITHUB_TOKEN', 'REVIEWDEBT_CHAT_STATE_KEY']); }
  });
});
