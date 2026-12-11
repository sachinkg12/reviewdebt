import { describe, it, expect, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { readReportArchive } from '../adapters/github/report-archive.js';
import { downloadReportArchive } from '../adapters/github/report-download.js';
import { GitHubReviewReports } from '../adapters/github/reports.js';
import { reportZip } from '../../../../scripts/test-fixtures/report-zip.mjs';
const info = { owner:'example',repository:'app',number:1,url:'https://github.com/example/app/pull/1',title:'Fixture',body:'',baseRef:'a'.repeat(40),headRef:'b'.repeat(40),headRepository:'contributor/app',changedFiles:1 }, policy={workflow:'.github/workflows/reviewdebt.yml',artifact:'reviewdebt-report',filename:'reviewdebt-analysis.json'};
const digest=(bytes:Uint8Array)=>'sha256:'+createHash('sha256').update(bytes).digest('hex');
describe('bounded report archives and credential-safe acquisition',()=>{
  it('reads an independently generated Python ZIP without writing/executing entries',async()=>{
    const archive=await readFile(new URL('./fixtures/python-report.zip',import.meta.url));expect(readReportArchive(archive,policy.filename)).toEqual({fixture:'independent Python zipfile',text:'世界🌎'});
  });
  it('rejects traversal, duplicate/ambiguous reports, symlinks, oversized expansion and corrupt data',()=>{
    const good={name:policy.filename,text:'{"value":1}'};
    for(const entries of [[{...good,name:'../'+policy.filename}],[good,good],[good,{...good,name:'other/'+policy.filename}],[{...good,attributes:0xa1ff0000}],[{...good,text:'x'.repeat(4000001)}]])expect(()=>readReportArchive(reportZip(entries),policy.filename)).toThrow();
    const corrupted=reportZip([good]);corrupted[32+policy.filename.length]^=0xff;expect(()=>readReportArchive(corrupted,policy.filename)).toThrow();
    expect(()=>readReportArchive(reportZip([good]).subarray(0,30),policy.filename)).toThrow();
  });
  it('authenticates only the GitHub API request and strips credentials on the approved blob redirect',async()=>{
    const archive=reportZip([{name:policy.filename,text:'{"value":1}'}]), request=vi.fn(async (_url:string|URL|Request, _init?:RequestInit)=>request.mock.calls.length===1?new Response(null,{status:302,headers:{location:'https://productionresultssa1.blob.core.windows.net/artifact?sig=test'}}):new Response(archive));
    const bytes=await downloadReportArchive('https://api.github.com','/repos/example/app/actions/artifacts/9/zip','fixture-secret',digest(archive),request);expect(bytes.equals(archive)).toBe(true);
    expect((request.mock.calls[0]![1]!.headers as Record<string,string>).Authorization).toBe('Bearer fixture-secret');expect(JSON.stringify(request.mock.calls[1]![1])).not.toContain('fixture-secret');expect(request.mock.calls[1]![1]!.redirect).toBe('error');
  });
  it('blocks malicious redirects before contacting them and rejects oversized or digest-mismatched responses',async()=>{
    for(const location of ['http://127.0.0.1/secret','https://api.github.com.evil.test/file','https://token@productionresultssa1.blob.core.windows.net/file','https://127.0.0.1/file']){const request=vi.fn(async()=>new Response(null,{status:302,headers:{location}}));await expect(downloadReportArchive('https://api.github.com','/repos/example/app/actions/artifacts/9/zip','fixture-secret','sha256:'+'0'.repeat(64),request)).rejects.toThrow();expect(request).toHaveBeenCalledTimes(1);}
    await expect(downloadReportArchive('https://api.github.com','/repos/example/app/actions/artifacts/9/zip',undefined,'sha256:'+'0'.repeat(64),async()=>new Response('different'))).rejects.toThrow('digest');
    await expect(downloadReportArchive('https://api.github.com','/repos/example/app/actions/artifacts/9/zip',undefined,'sha256:'+'0'.repeat(64),async()=>new Response('x',{headers:{'content-length':'8000001'}}))).rejects.toThrow('limit');
  });
  it('selects only the configured successful current-head fork run/artifact and labels provenance limits',async()=>{
    const archive=reportZip([{name:policy.filename,text:'{"fixture":true}'}]);let invalid=false;
    const reader={json:vi.fn(async(path:string)=>path.includes('/artifacts?')?{artifacts:[{id:9,name:policy.artifact,expired:false,size_in_bytes:archive.length,digest:digest(archive),workflow_run:{id:7,head_sha:info.headRef}}]}:{workflow_runs:[{id:7,path:policy.workflow,head_sha:invalid?'a'.repeat(40):info.headRef,event:'pull_request',status:'completed',conclusion:'success',repository:{full_name:'example/app'},head_repository:{full_name:'contributor/app'},pull_requests:[{number:1}]}]}),archive:vi.fn(async()=>archive)};
    const acquired=await new GitHubReviewReports(reader,policy).acquire(info);expect(acquired.status).toBe('available');expect(acquired.report).toEqual({fixture:true});expect(acquired.origin!.headRef).toBe(info.headRef);expect(acquired.note).toContain('not proof');
    invalid=true;reader.archive.mockClear();expect((await new GitHubReviewReports(reader,policy).acquire(info)).status).toBe('missing');expect(reader.archive).not.toHaveBeenCalled();
    expect((await new GitHubReviewReports({...reader,json:async()=>{throw new Error('403');}},policy).acquire(info)).status).toBe('unavailable');
  });
});
