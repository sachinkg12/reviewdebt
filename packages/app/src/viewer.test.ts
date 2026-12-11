import { describe, it, expect, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFile } from 'node:fs/promises';
import { demoAnalysis } from './demo.js';
import { runSemanticReview, collectFindings, ReviewHistoryRepository, MemoryStateStore, trackReviewDebt } from '@reviewdebt/analysis';
import type { ChangeAnalysis } from '@reviewdebt/analysis';
function response(value: unknown) { return { ok: true, json: async () => value }; }
async function viewer(analysis: ChangeAnalysis, staticMode = true) {
  const html = await readFile(new URL('../web/index.html', import.meta.url), 'utf8'), script = await readFile(new URL('../web/app.js', import.meta.url), 'utf8');
  const dom = new JSDOM(html, { url: 'http://127.0.0.1:4317/', runScripts: 'outside-only' });
  const w = dom.window;
  w.HTMLElement.prototype.scrollIntoView = () => {};
  w.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  w.HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  if (staticMode) (w as unknown as { __REVIEWDEBT__: ChangeAnalysis }).__REVIEWDEBT__ = analysis;
  const fetch = vi.fn(async (url: string) => response(url === '/api/config' ? { repository: 'fixture', providers: [{ id: 'scripted', label: 'Scripted', ready: true }] } : analysis));
  w.fetch = fetch as never; w.eval(script); if (!staticMode) { await vi.waitFor(() => expect(fetch).toHaveBeenCalled()); (w.document.getElementById('demo') as HTMLButtonElement).click(); }
  await vi.waitFor(() => expect(w.document.querySelector('#change-title')!.textContent).toBe(analysis.title));
  const button = (id: string) => w.document.getElementById(id) as HTMLButtonElement;
  return { dom, w, fetch, button };
}
describe('offline and running viewer journeys', () => {
  it('renders a saved tracking snapshot without network calls or a false zero', async () => {
    const a=demoAnalysis();a.tracking=trackReviewDebt(a,{scope:'PR:1'});
    const {dom,w,fetch}=await viewer(a);
    try{expect(w.document.querySelector('#saved-review-debt')!.textContent).toContain('incomplete');expect(w.document.querySelector('#saved-review-debt')!.textContent).toContain('unknown coverage');expect(fetch).not.toHaveBeenCalled();}
    finally{dom.window.close();}
  });
  it('opens a real-work entry screen without acquiring synthetic source or making model requests', async () => {
    const dom=new JSDOM(await readFile(new URL('../web/index.html',import.meta.url),'utf8'),{url:'http://127.0.0.1:4317',runScripts:'outside-only'}), w=dom.window;
    try {const fetch=vi.fn(async()=>response({repository:'/fixture',providers:[]}));w.fetch=fetch as never;w.eval(await readFile(new URL('../web/app.js',import.meta.url),'utf8'));await vi.waitFor(()=>expect(w.document.querySelector('#change-title')!.textContent).toBe('Review a committed change'));
      expect(fetch.mock.calls).toHaveLength(1);expect((w.document.querySelector('#analysis-shell')as HTMLElement).hidden).toBe(true);expect((w.document.querySelector('#review-welcome')as HTMLElement).hidden).toBe(false);expect(w.document.querySelector('#welcome-provider-status')!.textContent).toContain('No model is configured');
    } finally {dom.window.close();}
  });

  it('reopens an acquired analysis from a local session link without fetching source or invoking a model', async () => {
    const analysis={...demoAnalysis(),demo:false,title:'Actual pinned PR'}, dom=new JSDOM(await readFile(new URL('../web/index.html',import.meta.url),'utf8'),{url:'http://127.0.0.1:4317/?analysisId='+encodeURIComponent(demoAnalysis().id),runScripts:'outside-only'}),w=dom.window;
    try {const fetch=vi.fn(async(url:string)=>response(url==='/api/config'?{repository:'/fixture',providers:[]}:analysis));w.fetch=fetch as never;w.eval(await readFile(new URL('../web/app.js',import.meta.url),'utf8'));await vi.waitFor(()=>expect(w.document.querySelector('#change-title')!.textContent).toBe('Actual pinned PR'));
      expect(fetch.mock.calls.map(([url])=>url)).toEqual(['/api/config','/api/analysis?analysisId='+encodeURIComponent(analysis.id)]);expect(w.document.querySelector('#status')!.textContent).toContain('Pinned source');expect(w.location.search).toContain('analysisId=');
    }finally{dom.window.close();}
  });
  it('leaves an expired or mismatched session link at real-work entry without substituting an example', async () => {
    for(const failure of ['expired','mismatched']){
      const dom=new JSDOM(await readFile(new URL('../web/index.html',import.meta.url),'utf8'),{url:'http://127.0.0.1:4317/?analysisId=missing',runScripts:'outside-only'}),w=dom.window;
      try{const fetch=vi.fn(async(url:string)=>url==='/api/config'?response({repository:'/fixture',providers:[]}):failure==='expired'?{ok:false,json:async()=>({error:'Analysis expired. Load the PR again.'})}:response(demoAnalysis()));w.fetch=fetch as never;w.eval(await readFile(new URL('../web/app.js',import.meta.url),'utf8'));await vi.waitFor(()=>expect(w.document.querySelector('#status')!.textContent).toContain('Could not reopen analysis'));expect((w.document.querySelector('#analysis-shell')as HTMLElement).hidden).toBe(true);expect(fetch.mock.calls.map(([url])=>url)).toEqual(['/api/config','/api/analysis?analysisId=missing']);
      }finally{dom.window.close();}
    }
  });

  it('shows local facts in a contextual offline report without a legacy report', async () => {
    const a: ChangeAnalysis = demoAnalysis(); delete (a as { report?: unknown }).report;
    const { dom, w, button } = await viewer(a);
    try { button('brief').click(); expect(w.document.querySelector('#explanation')!.textContent).toContain('createPayment'); expect(w.document.querySelector('#toast')!.textContent).not.toContain('undefined'); }
    finally { dom.window.close(); }
  });
  it('opens service relationships by keyboard with readable labels and exact source evidence', async () => {
    const a = demoAnalysis(), path = 'src/checkout/submit.ts';
    const evidence = { path, ref: a.graph.baseRef, line: 2, detail: 'Literal route declaration' };
    a.graph.nodes.push({ id: 'resource:test-opaque-id', kind: 'resource', label: 'http:GET /payments', component: 'resources', change: 'removed', potentiallyAffected: false, addedLines: 0, deletedLines: 0, before: evidence });
    a.graph.edges.push({ id: 'resource:test-edge', source: `file:${path}`, target: 'resource:test-opaque-id', relation: 'resource_declares', change: 'removed', evidence: [evidence] });
    const { dom, w } = await viewer(a);
    try {
      const resource = w.document.querySelector('#boundary-graph [data-node]')!;
      resource.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      const selection = w.document.querySelector('#selection')!;
      expect(selection.textContent).toContain('http:GET /payments'); expect(selection.textContent).toContain('declares · removed'); expect(selection.textContent).not.toContain('test-opaque-id');
      (selection.querySelector('[data-edge]') as HTMLButtonElement).click();
      expect(selection.textContent).toContain(`${path} → http:GET /payments`);
      (selection.querySelector('[data-path]') as HTMLButtonElement).click();
      expect(w.document.querySelector('#source-dialog')!.hasAttribute('open')).toBe(true);
      expect(w.document.querySelector('.source-highlight')!.getAttribute('data-line')).toBe('2');
    } finally { dom.window.close(); }
  });
  it('shows saved completion, validation, usage, partial work and exact cited source lines', async () => {
    const a = demoAnalysis();
    a.semanticReview = await runSemanticReview(a, { id: 'scripted', explain: async (u) => ({ provider: 'scripted', summary: 'Scripted check.', intent: { statement: 'Fixture change', basis: 'author-stated', evidenceIds: ['pr:title'] },
      changes: [{ statement: 'Interface changed.', evidenceIds: [u.evidenceIds.find((id) => id.startsWith('file:')) ?? u.evidenceIds.find((id) => !id.startsWith('pr:'))!] }], effects: [], questions: [], unknowns: [] }) });
    a.semanticReview.validation!.push({ validator: 'test', severity: 'warning', statement: 'Inspect this unresolved interpretation.' });
    const { dom, w } = await viewer(a);
    try {
      expect(w.document.querySelector('#metrics')!.textContent).toContain('complete');
      expect(w.document.querySelector('#semantic-review')!.textContent).toContain('Inspect this unresolved interpretation');
      expect(w.document.querySelector('#semantic-review')!.textContent).toContain('Usage and budgets');
      const citation = [...w.document.querySelectorAll('.semantic-citation')].find((b) => b.textContent!.includes('src/')) as HTMLButtonElement; citation.click();
      expect(w.document.querySelector('#source-dialog')!.hasAttribute('open')).toBe(true);
      expect(w.document.querySelector('.source-highlight')).not.toBeNull();
    } finally { dom.window.close(); }
  });
  it('filters retained findings and saves a local review decision while keeping saved HTML read-only', async () => {
    const a = demoAnalysis(); a.findingReview = collectFindings(a);
    const history = new ReviewHistoryRepository(new MemoryStateStore()); a.history = await history.record(a, 'PR:42');
    const { dom, w, fetch } = await viewer(a, false);
    try {
      const filter = w.document.querySelector('#finding-filter') as HTMLSelectElement;
      filter.value = 'resolved'; filter.dispatchEvent(new w.Event('change')); expect(w.document.querySelector('#findings-view')!.textContent).toContain('0/1');
      const fresh = w.document.querySelector('#finding-filter') as HTMLSelectElement; fresh.value = 'all'; fresh.dispatchEvent(new w.Event('change'));
      (w.document.querySelector('[data-decision]') as HTMLButtonElement).click();
      const form = w.document.querySelector('#disposition-form') as HTMLFormElement;
      (form.elements.namedItem('state') as HTMLSelectElement).value = 'acknowledged';
      (form.elements.namedItem('reviewer') as HTMLInputElement).value = 'Reviewer';
      (form.elements.namedItem('reason') as HTMLTextAreaElement).value = '<img src=x> Checked.';
      const updated = { ...a.history, findings: a.history.findings.map((f) => ({ ...f, disposition: { state: 'acknowledged', reviewer: 'Reviewer', reason: '<img src=x> Checked.' } })) };
      fetch.mockImplementation(async () => response(updated));
      form.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
      await vi.waitFor(() => expect(w.document.querySelector('#toast')!.textContent).toContain('Decision saved'));
      expect(w.document.querySelector('#findings-view')!.textContent).toContain('acknowledged'); expect(w.document.querySelector('#findings-view img')).toBeNull();
    } finally { dom.window.close(); }
    const saved = await viewer(a, true); try { expect(saved.w.document.querySelector('[data-decision]')).toBeNull(); expect(saved.button('cancel-review').disabled).toBe(true); } finally { saved.dom.window.close(); }
  });
  it('updates the main dashboard after execution and supports an explicit cancellation request', async () => {
    const a = demoAnalysis(); const result = await runSemanticReview(a, { id: 'scripted', explain: async (u) => ({ provider: 'scripted', summary: 'Accepted fixture interpretation', intent: { statement: 'Fixture', basis: 'author-stated', evidenceIds: ['pr:title'] }, changes: [], effects: [], questions: [], unknowns: [] }) });
    const { dom, w, fetch, button } = await viewer(a, false);
    try {
      fetch.mockImplementation(async (url) => response(url === '/api/review' ? result : { cancelled: true }));
      button('open-ai').click(); const consent = w.document.querySelector('#consent') as HTMLInputElement; consent.checked = true; consent.dispatchEvent(new w.Event('change'));
      button('run-ai').click(); await vi.waitFor(() => expect(w.document.querySelector('#metrics')!.textContent).toContain(result.status));
      button('cancel-review').click(); await vi.waitFor(() => expect(w.document.querySelector('#toast')!.textContent).toContain('Cancellation requested'));
    } finally { dom.window.close(); }
  });
  it('keeps a newly selected analysis when an earlier review refresh finishes later', async () => {
    const a = demoAnalysis(), next = demoAnalysis('followup'); next.title = 'A different selected change';
    const result = await runSemanticReview(a, { id: 'scripted', explain: async () => ({ provider: 'scripted', summary: 'Earlier review', intent: { statement: 'Fixture', basis: 'author-stated', evidenceIds: ['pr:title'] }, changes: [], effects: [], questions: [], unknowns: [] }) });
    const { dom, w, fetch, button } = await viewer(a, false);
    let finishRefresh!: (value: typeof a) => void;
    const refresh = new Promise<typeof a>((resolve) => { finishRefresh = resolve; });
    try {
      fetch.mockImplementation(async (url) => response(url === '/api/review' ? result : url.startsWith('/api/analysis?') ? await refresh : next));
      button('open-ai').click(); const consent = w.document.querySelector('#consent') as HTMLInputElement; consent.checked = true; consent.dispatchEvent(new w.Event('change'));
      button('run-ai').click();
      await vi.waitFor(() => expect(fetch.mock.calls.some(([url]) => url.startsWith('/api/analysis?'))).toBe(true));
      button('demo').click(); await vi.waitFor(() => expect(w.document.querySelector('#change-title')!.textContent).toBe(next.title));
      finishRefresh({ ...a, semanticReview: result });
      await vi.waitFor(() => expect(button('run-ai').textContent).toBe('Generate PR explanation'));
      expect(w.document.querySelector('#change-title')!.textContent).toBe(next.title);
      expect(w.document.querySelector('#metrics')!.textContent).toContain('Not reviewed');
    } finally { finishRefresh(a); dom.window.close(); }
  });
});
