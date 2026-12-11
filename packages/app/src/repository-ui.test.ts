import { describe,it,expect,vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFile } from 'node:fs/promises';
import { ReviewWorkspace } from './workspace.js';
import { ReviewViewController } from './review-views.js';
import { demoAnalysis } from './demo.js';
import { inspectRepository } from '@reviewdebt/analysis';
import { resolve } from 'node:path';
describe('repository capabilities inside the existing app',()=>{
 it('offers a no-PR repository entry and shows current-source meter through shared views',async()=>{
  const {view}=await inspectRepository(resolve(import.meta.dirname,'../../..'));
  // This test uses the real current checkout read only; no code/test command is executed by inspection.
  const workspace=new ReviewWorkspace(resolve(import.meta.dirname,'../../..'),{environment:{}});workspace.remember(view,'repository:snapshot:HEAD');const controller=new ReviewViewController(workspace);
  const dom=new JSDOM('<main id="workspace"></main>',{url:'http://127.0.0.1:4317',runScripts:'outside-only'}),w=dom.window;
  try{w.eval(await readFile(new URL('../web/review-workspace.js',import.meta.url),'utf8'));const request=(section:string,data:Record<string,unknown>)=>controller.dispatch(section,data),onSource=vi.fn();
   const widget=(w as any).createReviewDebtWorkspace(w.document.getElementById('workspace'),{getAnalysis:()=>view,request,readSource:async()=>({text:'source',complete:true}),onSource,onQuestion:vi.fn(),download:vi.fn()});await widget.open();
   expect(w.document.querySelector('[data-review-file]')).not.toBeNull();(w.document.querySelector('[data-review-open-file]')as HTMLElement).click();expect(onSource).toHaveBeenCalledWith(expect.objectContaining({side:'after',ref:view.graph.headRef}));(w.document.querySelector('[data-review-tab="tracking"]')as HTMLElement).click();await vi.waitFor(()=>expect(w.document.querySelector('.review-debt')!.textContent).toContain('Repository meter'));
   expect(w.document.querySelector('.review-debt')!.textContent).toContain('Current eligible source');expect(w.document.querySelector('.review-debt')!.textContent).not.toContain('undefined');
   (w.document.querySelector('[data-review-debt-record]')as HTMLElement).click();await vi.waitFor(()=>expect(w.document.querySelector('.review-debt')!.textContent).toContain('1 retained observations'));widget.destroy();
  }finally{workspace.close();dom.window.close();}
 });
 it('retains the existing PR entry and adds an independent repository form',async()=>{
  const html=await readFile(new URL('../web/index.html',import.meta.url),'utf8'),dom=new JSDOM(html);try{expect(dom.window.document.querySelector('#welcome-repository')).not.toBeNull();expect(dom.window.document.querySelector('#repository-form [name="ref"]')).not.toBeNull();expect(dom.window.document.querySelector('#github-form')).not.toBeNull();expect(demoAnalysis().demo).toBe(true);}finally{dom.window.close();}
 });
});
