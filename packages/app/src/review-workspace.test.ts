import { describe,it,expect,vi } from 'vitest';
import { JSDOM } from 'jsdom';
import {readFile} from 'node:fs/promises';
import { ReviewWorkspace } from './workspace.js';
import { ReviewViewController } from './review-views.js';
import { demoAnalysis } from './demo.js';
import { inspectReadiness } from './readiness.js';
async function setup(decorate?: (analysis: ReturnType<typeof demoAnalysis>) => void, paneWidth?: number){
 const analysis=demoAnalysis();decorate?.(analysis);const workspace=new ReviewWorkspace('/fixture',{environment:{}});workspace.remember(analysis,'PR:workspace');const controller=new ReviewViewController(workspace), dom=new JSDOM('<main id="workspace"></main>',{url:'http://127.0.0.1:4317',runScripts:'outside-only'}), w=dom.window;
 w.eval(await readFile(new URL('../web/review-workspace.js',import.meta.url),'utf8')); const readSource=vi.fn(async(reference:{path:string;side:'before'|'after';ref:string})=>({...(await workspace.reader.read(analysis,reference.path,reference.side))!,path:reference.path,side:reference.side,ref:reference.ref})),source=vi.fn(),question=vi.fn(),download=vi.fn(), request=vi.fn((section:string,data:Record<string,unknown>)=>controller.dispatch(section,data));
 const widget=(w as any).createReviewDebtWorkspace(w.document.getElementById('workspace'),{instanceId:'test',getAnalysis:()=>analysis,request,readSource,onSource:source,onQuestion:question,download});if(paneWidth){Object.defineProperty(w.document.getElementById('workspace')!,'clientWidth',{value:paneWidth});Object.defineProperty(w.document.querySelector('[data-review-layout]')!,'clientWidth',{value:paneWidth-40});}await widget.open();
 const click=(selector:string)=>(w.document.querySelector(selector)as HTMLElement).click();return{analysis,workspace,controller,dom,w,widget,click,request,readSource,source,question,download};
}
describe('the shared review workspace, not a decorative graph',()=>{
 it('shows unknown debt without saving; imports are explicit and recording stays local',async()=>{
  const t=await setup();try{
   t.click('[data-review-tab="tracking"]');await vi.waitFor(()=>expect(t.w.document.querySelector('.review-debt')).not.toBeNull());
   expect(t.w.document.querySelector('.review-debt')!.textContent).toContain('incomplete');expect(t.w.document.querySelector('.review-debt')!.textContent).toContain('No recorded observations yet');
   expect(t.request.mock.calls.some(([section,data])=>section==='tracking'&&data.record===true)).toBe(false);
   t.click('[data-review-debt-template]');expect(t.download.mock.calls[0]![1].artifacts).toEqual([]);
   t.click('[data-review-debt-record]');await vi.waitFor(()=>expect(t.w.document.querySelector('.review-debt')!.textContent).toContain('1 retained observations'));
   expect(t.w.document.querySelector('.review-debt tbody:last-of-type')).not.toBeNull();
   const count=t.workspace.analyses.get(t.analysis.id)!.tracking!.counts.addedSourceLines;
   const result=await t.controller.dispatch('tracking',{analysisId:t.analysis.id})as any;expect(result.history.aggregate.addedSourceLines).toBe(count);
   await expect(t.controller.dispatch('tracking',{analysisId:t.analysis.id,evidence:{version:1,repositoryId:'wrong',headRef:t.analysis.graph.headRef,artifacts:[]}})).rejects.toThrow('binding');
   expect(t.request.mock.calls.some(([section])=>['send','review'].includes(section))).toBe(false);
   t.click('[data-review-tab="graph"]');await vi.waitFor(()=>expect(t.w.document.querySelector('[data-review-node]')).not.toBeNull());
  }finally{t.widget.destroy();t.dom.window.close();}
 });
 it('pages tracking files and rejects imports/records when the current PR cannot be verified',async()=>{
  const t=await setup();try{
   const first=await t.controller.dispatch('tracking',{analysisId:t.analysis.id,limit:1})as any;expect(first.snapshot.files).toHaveLength(1);expect(first.page.next).toBe(1);expect(first.template.sourceBindings.length).toBeLessThanOrEqual(1);
   const second=await t.controller.dispatch('tracking',{analysisId:t.analysis.id,limit:1,offset:1})as any;expect(second.snapshot.files[0].path).not.toBe(first.snapshot.files[0].path);expect(second.snapshot.counts).toEqual(first.snapshot.counts);
   vi.spyOn(t.workspace,'current').mockRejectedValue(new Error('PR head changed'));
   await expect(t.controller.dispatch('tracking',{analysisId:t.analysis.id,record:true})).rejects.toThrow('head changed');
   await expect(t.controller.dispatch('tracking',{analysisId:t.analysis.id,evidence:{}})).rejects.toThrow('head changed');
   const history=await t.controller.dispatch('tracking',{analysisId:t.analysis.id})as any;expect(history.history.openScopes).toBe(0);
  }finally{t.widget.destroy();t.dom.window.close();}
 });
 it('opens changed files, inspects pinned source by keyboard, and keeps full-file/question actions explicit',async()=>{
  const t=await setup();try{
   expect(t.w.document.querySelector('[data-review-overview]')!.textContent).toContain('No model interpretation');
   expect(t.w.document.querySelector('[data-review-file]')).not.toBeNull();
   const node=t.w.document.querySelector('[data-review-node][aria-label*="file"]')!;node.dispatchEvent(new t.w.KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
   await vi.waitFor(()=>expect(t.w.document.querySelector('[data-review-code]')!.textContent).toContain('after'));
   expect(t.readSource).toHaveBeenCalled();expect(t.source).not.toHaveBeenCalled();
   t.click('[data-review-open-file]');expect(t.source.mock.calls[0]![0].ref).toBe(t.analysis.graph.headRef);
   t.click('[data-review-ask-file]');expect(t.question.mock.calls[0]![0].mode).toBe('selected');expect(t.question.mock.calls[0]![0].attachments[0].kind).toBe('file');
   expect(t.request.mock.calls.some(([section])=>['send','review'].includes(section))).toBe(false);
   t.click('[data-review-tab="ontology"]');await vi.waitFor(()=>expect(t.w.document.querySelector('[data-review-content]')!.textContent).toContain('Represented source vocabulary'));t.click('[data-review-export-ontology]');expect(t.download).toHaveBeenCalled();
   expect(t.w.document.querySelector('[data-review-content] script')).toBeNull();
  }finally{t.widget.destroy();t.dom.window.close();}
 });
 it('keeps distinct origin colors, named directed edges, selection and inspector through camera changes',async()=>{
  const t=await setup();try{
   const edges=[...t.w.document.querySelectorAll('svg [data-review-edge]')];expect(edges.length).toBeGreaterThan(1);
   const colors=new Map<string,string>();for(const edge of edges){const origin=edge.getAttribute('data-origin')!,stroke=edge.querySelector('[data-review-arrow]')!.getAttribute('stroke')!;if(colors.has(origin))expect(stroke).toBe(colors.get(origin));colors.set(origin,stroke);expect(edge.getAttribute('aria-label')).toMatch(/imports|calls/);expect(edge.querySelector('[data-review-arrow]')!.getAttribute('marker-end')).toContain('url(');}
   expect(new Set(colors.values()).size).toBe(colors.size);
   edges[0]!.dispatchEvent(new t.w.MouseEvent('click',{bubbles:true}));expect(t.w.document.querySelector('[data-review-detail]')!.textContent).toContain('Pinned evidence');expect(t.w.document.querySelector('svg .review-map-edge.is-selected')).not.toBeNull();
   const selected=t.w.document.querySelector('svg .review-map-edge.is-selected')!.getAttribute('data-review-edge'),before=t.w.document.querySelector('[data-review-camera]')!.getAttribute('transform');t.click('[data-review-zoom="in"]');expect(t.w.document.querySelector('[data-review-camera]')!.getAttribute('transform')).not.toBe(before);expect(t.w.document.querySelector('svg .review-map-edge.is-selected')!.getAttribute('data-review-edge')).toBe(selected);t.click('[data-review-zoom="fit"]');expect(t.w.document.querySelector('[data-review-detail]')!.textContent).toContain('Pinned evidence');
  }finally{t.widget.destroy();t.dom.window.close();}
 });
 it('separates parallel import/call arrows and identifies removed relationships without relying on color',async()=>{
  const t=await setup(analysis=>{const edge=analysis.graph.edges.find(e=>e.relation==='imports'&&e.target==='file:src/billing/charge.ts')!;analysis.graph.edges.push({...edge,id:'removed-call',relation:'calls',change:'removed'});});try{
   const arrows=[...t.w.document.querySelectorAll('svg [data-review-edge]')],removed=arrows.find(e=>e.getAttribute('aria-label')!.includes('removed'))!;
   expect(removed).toBeDefined();expect(removed.getAttribute('aria-label')).toContain('calls');expect(removed.querySelector('[data-review-arrow]')!.getAttribute('stroke-dasharray')).toBe('8 5');
   const parallel=arrows.find(e=>e!==removed&&e.getAttribute('data-origin')===removed.getAttribute('data-origin'))!;expect(parallel).toBeDefined();expect(parallel.querySelector('[data-review-arrow]')!.getAttribute('d')).not.toBe(removed.querySelector('[data-review-arrow]')!.getAttribute('d'));
   removed.dispatchEvent(new t.w.MouseEvent('click',{bubbles:true}));expect(t.w.document.querySelector('[data-review-detail]')!.textContent).toContain('removed');
  }finally{t.widget.destroy();t.dom.window.close();}
 });
 it('exposes separate narrow-pane files/map/source controls without losing the selected source',async()=>{
  const t=await setup();try{
   t.click('[data-review-panel="files"]');expect(t.w.document.querySelector('[data-review-layout]')!.getAttribute('data-panel')).toBe('files');t.click('[data-review-panel="details"]');expect(t.w.document.querySelector('[data-review-layout]')!.getAttribute('data-panel')).toBe('details');await vi.waitFor(()=>expect(t.w.document.querySelector('[data-review-code]')!.textContent).toContain('after'));t.click('[data-review-panel="map"]');expect(t.w.document.querySelector('[data-review-layout]')!.getAttribute('data-panel')).toBe('map');expect(t.w.document.querySelector('.review-map-node.is-selected')).not.toBeNull();
  }finally{t.widget.destroy();t.dom.window.close();}
 });
 it('navigates files backward/forward, retains origin colors and escapes source; stale source cannot replace another selection',async()=>{
  const t=await setup();try{
   const files=[...t.w.document.querySelectorAll('[data-review-file]')];expect(files.length).toBeGreaterThan(1);const first=files[0]!.getAttribute('data-review-file'),second=files[1]!.getAttribute('data-review-file');
   t.click('[data-review-file="'+second+'"]');await vi.waitFor(()=>expect((t.w.document.querySelector('[data-review-back]')as HTMLButtonElement).disabled).toBe(false));await vi.waitFor(()=>expect(t.w.document.querySelector('[data-review-file][aria-current=true]')!.getAttribute('data-review-file')).toBe(second));
   t.click('[data-review-back]');await vi.waitFor(()=>expect(t.w.document.querySelector('[data-review-file][aria-current=true]')!.getAttribute('data-review-file')).toBe(first));t.click('[data-review-forward]');await vi.waitFor(()=>expect(t.w.document.querySelector('[data-review-file][aria-current=true]')!.getAttribute('data-review-file')).toBe(second));
   let finish!:(value:any)=>void;t.readSource.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
   const nodes=[...t.w.document.querySelectorAll('[data-review-node]')];nodes[0]!.dispatchEvent(new t.w.MouseEvent('click',{bubbles:true}));nodes[1]!.dispatchEvent(new t.w.MouseEvent('click',{bubbles:true}));
   await vi.waitFor(()=>expect(t.w.document.querySelector('[data-review-code]')!.textContent).not.toContain('Loading'));finish({text:'<img src=x> STALE_PRIVATE',ref:t.analysis.graph.headRef});await Promise.resolve();await Promise.resolve();expect(t.w.document.querySelector('[data-review-detail]')!.textContent).not.toContain('STALE_PRIVATE');expect(t.w.document.querySelector('[data-review-detail] img')).toBeNull();
  }finally{t.widget.destroy();t.dom.window.close();}
 });
 it('uses the actual narrow pane width when a hidden map is refreshed through navigation',async()=>{
  const t=await setup(undefined,463);try{
   t.click('[data-review-panel="details"]');const files=[...t.w.document.querySelectorAll('[data-review-file]')];(files[1]as HTMLElement).click();await vi.waitFor(()=>expect((t.w.document.querySelector('[data-review-back]')as HTMLButtonElement).disabled).toBe(false));t.click('[data-review-panel="details"]');t.click('[data-review-back]');await vi.waitFor(()=>expect(t.w.document.querySelector('[data-review-file][aria-current=true]')).not.toBeNull());t.click('[data-review-panel="map"]');expect(t.w.document.querySelector('.review-map')!.getAttribute('viewBox')!.split(' ')[2]).toBe('421');
  }finally{t.widget.destroy();t.dom.window.close();}
 });
 it('retains a local reviewer decision with escaped text and rejects unsupported view operations',async()=>{
  const t=await setup();try{
   t.click('[data-review-tab="findings"]');await vi.waitFor(()=>expect(t.w.document.querySelector('[data-review-decision]')).not.toBeNull());t.click('[data-review-decision]');
   const form=t.w.document.querySelector('[data-review-decision-form]')as HTMLFormElement;(form.elements.namedItem('reviewer')as HTMLInputElement).value='Reviewer';(form.elements.namedItem('reason')as HTMLTextAreaElement).value='<img src=x> checked';form.dispatchEvent(new t.w.Event('submit',{bubbles:true,cancelable:true}));
   await vi.waitFor(()=>expect(t.w.document.querySelector('[data-review-content]')!.textContent).toContain('acknowledged'));expect(t.w.document.querySelector('[data-review-content] img')).toBeNull();expect(t.analysis.history!.findings[0]!.disposition.reviewer).toBe('Reviewer');
   await expect(t.controller.dispatch('shell',{analysisId:t.analysis.id})).rejects.toThrow('Unsupported');await expect(t.controller.dispatch('graph',{analysisId:'other'})).rejects.toThrow('expired');
  }finally{t.widget.destroy();t.dom.window.close();}
 });
 it('does not attach a late view to a destroyed/replaced pane or retain its click handlers',async()=>{
  const t=await setup();try{let release!:(value:unknown)=>void;const waiting=new Promise((done)=>{release=done;});t.request.mockImplementationOnce(()=>waiting);t.click('[data-review-tab="ontology"]');t.widget.destroy();t.w.document.getElementById('workspace')!.innerHTML='<button data-review-ask>New pane</button>';release({entityTypes:[],relationTypes:[],limitations:[],note:'stale'});await Promise.resolve();await Promise.resolve();expect(t.w.document.getElementById('workspace')!.textContent).toBe('New pane');t.click('[data-review-ask]');expect(t.question).not.toHaveBeenCalled();}finally{t.dom.window.close();}
 });
});
describe('configuration diagnostic with no secret or live-status claims',()=>{
 it('never exposes configured keys and labels live/installation checks unverified',async()=>{
  const report=await inspectReadiness('/fixture',{OPENAI_API_KEY:'DO_NOT_PRINT_THIS_SECRET',OPENAI_MODEL:'fixture',REVIEWDEBT_GITHUB_TOKEN:'DO_NOT_PRINT_GITHUB',REVIEWDEBT_ALLOWED_GITHUB_REPOSITORIES:'["example/app"]'});
  expect(JSON.stringify(report)).not.toContain('DO_NOT_PRINT');expect(report.networkRequests).toBe(0);expect(report.checks.find((c)=>c.id==='provider:openai')!.status).toBe('pass');expect(report.checks.find((c)=>c.id==='live-model')!.status).toBe('not-verified');expect(report.checks.find((c)=>c.id==='chrome-native-installation')!.status).toBe('not-verified');
  const invalid=await inspectReadiness('/fixture',{REVIEWDEBT_PERSIST_ANALYSIS:'true'});expect(invalid.checks.find((c)=>c.id==='storage')!.status).toBe('action-needed');
 });
});
