(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let current, dialogText = '', toastTimer, evidence = [], selectedEvidence, selectedComponent;
  function toast(message) { $('toast').textContent = message; $('toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, 3500); }
  function diff(f) {
    return `<div class="evidence-file"><div class="file-heading"><span>${esc(f.path)}</span><span>source evidence</span></div><pre class="diff">${f.patch.split('\n').map((line) => `<span class="${line.startsWith('+') ? 'plus' : line.startsWith('-') ? 'minus' : ''}">${esc(line)}</span>`).join('\n')}</pre></div>`;
  }
  function textDialog(title, text) { dialogText = text; $('dialog-title').textContent = title; $('dialog-content').textContent = text; $('text-dialog').showModal(); }
  function sourceLink(item, label = 'Inspect source') {
    const index = evidence.push(item) - 1;
    return `<button class="source-link" data-source-index="${index}">${esc(label)} <span>${esc(item.path)}:${item.line}</span></button>`;
  }
  function functionCard(f) {
    const checks = current.analysis.graph.review.callChecks.filter((c) => c.targetId === f.id);
    return `<article class="function-change"><h4><code>${esc(f.name)}</code><span>${esc(f.change)} · ${f.signatureChanged ? 'interface changed' : 'body changed'}</span></h4>${f.signatureChanged ? `<div class="signature before"><span>BEFORE</span><code>${esc(f.before?.signature || '(not present)')}</code></div><div class="signature after"><span>AFTER</span><code>${esc(f.after?.signature || '(removed)')}</code></div>` : `<code class="source-excerpt">${esc((f.after || f.before).signature)}</code>`}${checks.map((c) => `<p class="call-result ${c.status === 'too-few' ? 'mismatch' : ''}">${esc(c.statement)}</p>`).join('')}<div class="source-links">${f.before ? sourceLink(f.before.evidence, 'Before') : ''}${f.after ? sourceLink(f.after.evidence, 'After') : ''}</div></article>`;
  }
  function callCard(c) {
    const check = current.analysis.graph.review.callChecks.find((f) => f.callId === c.id);
    return `<article class="call-site"><div><strong>${esc(c.caller)} → ${esc(c.callee)}</strong><span class="fact-label">${c.change === 'added' ? 'NEW OR CHANGED CALL' : 'UNCHANGED CALL'}</span></div><code class="source-excerpt">${esc(c.evidence.code)}</code>${check ? `<p class="call-result ${check.status === 'too-few' ? 'mismatch' : ''}">${esc(check.statement)}</p>` : ''}${sourceLink(c.evidence, 'Inspect call')}</article>`;
  }
  function importsBetween(source, target, change) {
    const g = current.analysis.graph, nodes = new Map(g.nodes.map((n) => [n.id, n]));
    return g.edges.filter((e) => e.relation === 'imports' && nodes.get(e.source)?.component === source && nodes.get(e.target)?.component === target && (!change || e.change === change));
  }
  function detailFocus(focus) {
    if (focus) { $('component-detail').focus({ preventScroll: true }); $('component-detail').scrollIntoView({ block: 'nearest', behavior: 'instant' }); }
  }
  function selectComponent(component, focus = false) {
    if (!component) return;
    selectedComponent = component;
    const g = current.analysis.graph, r = g.review;
    const functions = r.functions.filter((f) => f.component === component);
    const calls = r.calls.filter((c) => c.component === component || c.targetComponent === component);
    const nodes = new Map(g.nodes.map((n) => [n.id, n]));
    const relations = new Map();
    for (const e of g.edges.filter((e) => e.relation === 'imports')) {
      const a = nodes.get(e.source)?.component, b = nodes.get(e.target)?.component;
      if (a && b && a !== b && (a === component || b === component)) relations.set(JSON.stringify([a, b, e.change]), { a, b, change: e.change });
    }
    const members = g.nodes.filter((n) => ['file', 'test'].includes(n.kind) && n.component === component);
    $('detail-content').innerHTML = `<div class="detail-heading"><div><span class="fact-label">COMPONENT DETAILS · SOURCE ANALYSIS</span><h3 id="detail-title">${esc(component)}</h3></div><span>${members.filter((n) => n.change !== 'unchanged').length} changed / ${members.length} indexed files</span></div><h4 class="detail-subheading">What changed?</h4>${functions.map(functionCard).join('') || '<p class="muted">No changed exported top-level function was resolved here. This component provides context for the change.</p>'}<h4 class="detail-subheading">Who calls whom?</h4><p class="muted">Resolved references in the current snapshot; these are source call sites, not executed traces.</p>${calls.map(callCard).join('') || '<p class="muted">No supported function call sites were resolved. Imports may still connect this component.</p>'}<h4 class="detail-subheading">Connections</h4><div class="relation-list">${[...relations.values()].map((e) => `<button data-source-component="${esc(e.a)}" data-target-component="${esc(e.b)}" data-change="${e.change}">${esc(e.a)} → ${esc(e.b)} <span>${esc(e.change)} import · inspect evidence</span></button>`).join('') || '<p class="muted">No cross-component imports in scope.</p>'}</div><details><summary>Files in this component</summary>${members.map((n) => sourceLink({ ...(n.after || n.before), endLine: 1, code: '' }, n.change)).join('')}</details><p class="detail-limit">Possible impact remains a review question. External callers, type compatibility, tests, and production behavior are unverified.</p>`;
    document.querySelectorAll('[data-component]').forEach((el) => { el.classList.toggle('selected', el.dataset.component === component); el.setAttribute('aria-pressed', String(el.dataset.component === component)); });
    detailFocus(focus);
  }
  function selectRelation(source, target, change, focus = false) {
    const g = current.analysis.graph;
    const edges = importsBetween(source, target, change);
    const calls = g.review.calls.filter((c) => c.component === source && c.targetComponent === target);
    $('detail-content').innerHTML = `<div class="detail-heading"><div><span class="fact-label">CONNECTION DETAILS</span><h3 id="detail-title">${esc(source)} → ${esc(target)}</h3></div><span>${esc(change)} import</span></div><p>This dependency is observed in import declarations. Current function calls resolved across the same boundary appear separately below.</p><h4 class="detail-subheading">Import evidence</h4>${edges.flatMap((e) => e.evidence).map((e) => `<p><code>${esc(e.detail)}</code></p>${sourceLink(e, e.ref === g.headRef ? 'After' : 'Before')}`).join('')}<h4 class="detail-subheading">Resolved calls across this boundary</h4>${calls.map(callCard).join('') || '<p class="muted">No supported call site was resolved in the current snapshot. An import alone does not establish a function call.</p>'}<div class="source-links"><button class="button" data-component="${esc(source)}">Inspect ${esc(source)}</button><button class="button" data-component="${esc(target)}">Inspect ${esc(target)}</button></div><p class="detail-limit">A new dependency can change execution paths. Its availability, latency, and runtime consequences require validation.</p>`;
    document.querySelectorAll('.map-component').forEach((el) => { el.classList.toggle('selected', [source, target].includes(el.dataset.component)); el.setAttribute('aria-pressed', String([source, target].includes(el.dataset.component))); });
    detailFocus(focus);
  }
  function showSource(mode) {
    const a = current.analysis, e = selectedEvidence, f = a.files.find((f) => f.path === e.path);
    const ref = mode === 'before' ? a.graph.baseRef : a.graph.headRef;
    $('source-title').textContent = ref === e.ref ? `${e.path}:${e.line}` : e.path;
    $('source-ref').textContent = `${mode === 'before' ? 'Before' : 'After'} · ${ref} · ${e.detail}`;
    document.querySelectorAll('[data-snapshot]').forEach((b) => { b.classList.toggle('active', b.dataset.snapshot === mode); b.disabled = f?.[b.dataset.snapshot] === undefined; });
    const code = f?.[mode];
    $('source-code').innerHTML = code === undefined ? 'Source is not present in this snapshot.' : code.split('\n').map((line, i) => `<span class="source-line ${ref === e.ref && i + 1 >= e.line && i + 1 <= (e.endLine || e.line) ? 'evidence-highlight' : ''}"><span class="line-number">${i + 1}</span>${esc(line)}</span>`).join('');
    if (!$('source-dialog').open) $('source-dialog').showModal();
    $('source-code').querySelector('.evidence-highlight')?.scrollIntoView({ block: 'nearest' });
  }
  function openSource(index) { selectedEvidence = evidence[index]; if (selectedEvidence) showSource(selectedEvidence.ref === current.analysis.graph.baseRef ? 'before' : 'after'); }
  function render(data) {
    current = data;
    const a = data.analysis, m = a.graph.metrics, followup = data.revision === 'followup';
    $('initial').classList.toggle('active', !followup); $('followup').classList.toggle('active', followup);
    document.querySelectorAll('a[href="/"], a[href="/?demo=followup"]').forEach((a) => { a.href = followup ? '/?demo=followup' : '/'; });
    $('head-ref').textContent = a.graph.headRef; $('activity').textContent = followup ? 'pushed a follow-up revision' : 'opened this pull request';
    $('comment-state').textContent = followup ? 'updated the existing comment · revision 2' : 'commented · revision 1';
    $('changed-count').textContent = m.changedFiles;
    const changed = a.graph.nodes.filter((n) => ['file', 'test'].includes(n.kind) && n.change !== 'unchanged');
    $('diff-total').textContent = `+${changed.reduce((s, n) => s + n.addedLines, 0)} −${changed.reduce((s, n) => s + n.deletedLines, 0)}`;
    // SVG is rendered by the engine's escaped, fixed-shape renderer; never by a model.
    $('graph').innerHTML = data.graphSvg;
    const r = a.graph.review;
    const failures = r.callChecks.filter((c) => c.status === 'too-few');
    const matching = r.callChecks.filter((c) => c.status === 'count-matches');
    $('attention').textContent = failures.length ? 'Caller mismatch' : matching.length ? 'Count check passes' : 'Inspect the change';
    $('attention').classList.toggle('updated', !failures.length);
    $('summary-metrics').innerHTML = [[failures.length, 'caller mismatches'], [r.functions.filter((f) => f.signatureChanged).length, 'interface changes'], [r.calls.length, 'resolved call sites'], [m.changedFiles, 'changed files']].map(([v, k]) => `<div><b>${v}</b><span>${k}</span></div>`).join('');
    evidence = [];
    const priority = failures[0] || matching[0];
    $('review-priority').classList.toggle('has-mismatch', !!failures.length);
    $('review-priority').innerHTML = priority ? `<span class="fact-label">${failures.length ? 'ARGUMENT-COUNT MISMATCH' : 'ARGUMENT COUNT MATCHES · TYPES UNCHECKED'}</span><h3>${esc(priority.statement)}</h3><p>${failures.length ? 'This call omits a required input. If emitted and executed as JavaScript, the omitted argument is undefined. Check the build diagnostics and how the callee handles missing input.' : 'This revision supplies the newly required argument. This specific check passes; type compatibility, authorization behavior, and tests still need validation.'}</p><div class="source-links">${priority.evidence.map((e, i) => sourceLink(e, ['Inspect caller', 'New interface', 'Previous interface'][i])).join('')}</div>` : '<h3>Inspect the changed interfaces and their callers</h3><p>No mismatch was found by the limited argument-count check. This is not a complete typecheck.</p>';
    const components = a.graph.nodes.filter((n) => n.kind === 'component');
    $('component-shortcuts').innerHTML = components.map((n) => `<button data-component="${esc(n.component)}">${esc(n.label)}</button>`).join('');
    const testPaths = new Set(a.graph.nodes.filter((n) => n.kind === 'test').map((n) => n.path));
    const decisions = r.observations.filter((o) => !testPaths.has(o.evidence.path) && (o.kind === 'condition-added' || o.kind === 'state-added'));
    $('observations').innerHTML = decisions.slice(0, 5).map((o) => `<article class="observation"><span class="observation-icon">↳</span><div><span class="fact-label">OBSERVED IN SOURCE</span><h4>${esc(o.statement)}</h4><code class="source-excerpt">${esc(o.evidence.code)}</code><p><strong>Review question:</strong> ${o.kind === 'state-added' ? 'What lifetime and persistence does this state need? Check restart behavior and concurrent access.' : 'Is this branch intentional for every caller? Check the returned value and the failure path.'}</p>${sourceLink(o.evidence)}</div></article>`).join('');
    const tests = a.graph.nodes.filter((n) => n.kind === 'test');
    $('observations').innerHTML += `<article class="observation"><span class="observation-icon">◷</span><div><span class="fact-label">VALIDATION STILL NEEDED</span><h4>${tests.some((n) => n.change !== 'unchanged') ? 'Test source changed; execution is unknown' : 'Connected tests exist, but none changed'}</h4><p>${tests.length} test file(s) are in the indexed graph. Run and inspect tests for the new conditions and interface; this analyzer has not executed them.</p><p>Callers in other services and production traffic remain unknown.</p></div></article>`;
    const preferred = failures[0] && r.functions.find((f) => f.id === failures[0].targetId)?.component;
    selectComponent(selectedComponent && components.some((n) => n.component === selectedComponent) ? selectedComponent : preferred || components[0]?.component);
    $('evidence-count').textContent = `(${changed.length})`; $('file-evidence').innerHTML = data.evidence.changedFiles.map(diff).join(''); $('full-diffs').innerHTML = data.evidence.changedFiles.map(diff).join('');
    $('context-plan').innerHTML = `<p class="context-stat"><b>${a.plan.units.length} requests planned</b> · ${a.plan.maxInputBytes.toLocaleString()} bytes in the largest evidence payload · ${a.plan.omittedPaths.length} changed paths without a patch.</p><p class="muted">Related excerpts are packed by component; separate requests inspect imports crossing boundaries. Planned requests are not completed reviews.</p>${a.plan.units.slice(0, 12).map((u) => `<div class="unit-row"><span><code>${esc(u.phase)}</code> ${esc(u.component)}</span><span>${u.inputBytes.toLocaleString()} bytes</span></div>`).join('')}`;
    $('coverage-text').textContent = `${a.plan.units.length} bounded requests are ready; none has been sent to a model. ${a.plan.representedBoundaryEdges} cross-component import relationships are represented. This is not a merge approval.`;
    $('checks-details').innerHTML = `<p>Compared <code>${esc(a.graph.baseRef)}</code> → <code>${esc(a.graph.headRef)}</code>.</p><p>${m.changedFiles} changed files, ${m.changedComponents} changed components, ${a.plan.units.length} planned model requests.</p>`;
  }
  async function load(revision) {
    $('initial').disabled = true; $('followup').disabled = true;
    try {
      const response = await fetch('/api/pr-demo?revision=' + encodeURIComponent(revision));
      if (!response.ok) throw new Error('Could not generate the example review.');
      render(await response.json());
      if (revision === 'followup') toast('Same comment updated with the follow-up revision.');
    } catch (e) { toast(e.message); } finally { $('initial').disabled = false; $('followup').disabled = false; }
  }
  document.querySelectorAll('[data-view]').forEach((button) => { button.onclick = () => {
    document.querySelectorAll('[data-view]').forEach((b) => b.classList.toggle('active', b === button));
    document.querySelectorAll('.pr-view').forEach((v) => v.classList.toggle('active', v.id === button.dataset.view + '-view'));
  }; });
  $('initial').onclick = () => load('initial'); $('followup').onclick = () => load('followup');
  $('markdown').onclick = () => textDialog('Actual PR comment Markdown', current.commentMarkdown);
  $('close-dialog').onclick = () => $('text-dialog').close();
  $('close-source').onclick = () => $('source-dialog').close();
  document.querySelectorAll('[data-snapshot]').forEach((b) => { b.onclick = () => showSource(b.dataset.snapshot); });
  function inspect(target) {
    if (target.dataset.component) selectComponent(target.dataset.component, true);
    else if (target.dataset.sourceComponent) selectRelation(target.dataset.sourceComponent, target.dataset.targetComponent, target.dataset.change, true);
    else if (target.dataset.sourceIndex !== undefined) openSource(Number(target.dataset.sourceIndex));
  }
  document.addEventListener('click', (event) => {
    const target = event.target.closest('[data-component],[data-source-component],[data-source-index]');
    if (target) inspect(target);
  });
  $('graph').addEventListener('keydown', (event) => {
    const target = event.target.closest('[role="button"]');
    if (target && ['Enter', ' '].includes(event.key)) { event.preventDefault(); inspect(target); }
  });
  $('copy').onclick = async () => { try { await navigator.clipboard.writeText(dialogText); toast('Copied.'); } catch { toast('Select and copy the text from the preview.'); } };
  $('install').onclick = (event) => {
    event.preventDefault();
    textDialog('Workflow shape · release location is a placeholder', `# After ReviewDebt is published, use its actual repository and pinned release.\nname: ReviewDebt\non:\n  pull_request:\n    types: [opened, synchronize, reopened, ready_for_review]\npermissions:\n  contents: read\n  pull-requests: write\n  checks: read\nconcurrency:\n  group: reviewdebt-\u0024{{ github.event.pull_request.number }}\n  cancel-in-progress: true\njobs:\n  review:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n        with:\n          fetch-depth: 0\n          persist-credentials: false\n      - uses: <OWNER>/<REVIEWDEBT-REPOSITORY>@<PINNED-RELEASE>\n        with:\n          visual: 'true'\n          llm-provider: \u0024{{ vars.REVIEWDEBT_PROVIDER || 'off' }}\n          llm-model: \u0024{{ vars.REVIEWDEBT_MODEL }}\n          llm-api-key: \u0024{{ secrets.REVIEWDEBT_API_KEY }}\n          llm-max-requests: '12'\n          comment-mode: upsert\n\n# Ordinary fork PR tokens may be read-only; reports still appear in the workflow.\n# The local demo does not install or run this workflow.`);
  };
  void load('initial');
})();
