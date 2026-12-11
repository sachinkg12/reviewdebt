(() => {
  'use strict';
  const $ = (id) => document.getElementById(id), esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let view, analysis, chat, workspaceView, source, report, epoch = 0, sourceEpoch = 0, staged;
  const request = async (message) => { const response = await chrome.runtime.sendMessage(message); if (!response?.ok) throw new Error(response?.error || 'The extension service is unavailable.'); return response.result; };
  const status = (text) => { $('connection-status').textContent = text; };
  function clearPane() {
    sourceEpoch++;
    workspaceView?.destroy(); workspaceView = undefined; $('extension-review-workspace').replaceChildren(); $('extension-review-workspace').hidden = true;
    chat?.destroy(); chat = undefined; $('extension-chat').replaceChildren(); $('extension-chat').hidden = true;
    analysis = undefined; source = undefined; report = undefined; staged = undefined; $('read-consent').checked = false; $('action-report').value = '';
    $('source-picker').hidden = true; $('source-path').value = ''; $('source-label').textContent = ''; $('source-file').replaceChildren(); $('source-text').replaceChildren(); $('initial-review').hidden = true; $('initial-review').replaceChildren();
    if ($('citation-dialog').open) $('citation-dialog').close(); $('citation-code').replaceChildren(); $('load-pr').disabled = false;
  }
  async function refresh() {
    const current = ++epoch; clearPane();
    try { const next = await request({ operation: 'view' }); if (current !== epoch) return; view = next; staged = view.attachment; $('selected-pr').textContent = view.url; status(view.selectionError || (staged ? 'Selected code is staged in extension memory. Load the PR before preparing a model question; it has not been sent.' : 'Nothing has been sent to a model.')); }
    catch (error) { if (current === epoch) status(error.message); }
  }
  function download(name, value) { const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' })), a = document.createElement('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 2000); }
  async function citation(ref, line) {
    const current = epoch, active = analysis; if (!active) return;
    let text = ref.text, start = ref.startLine;
    if (ref.origin === 'repository' && ref.path && [active.graph.baseRef, active.graph.headRef].includes(ref.ref)) { try { const value = await request({ operation: 'chat', data: { operation: 'source', analysisId: analysis.id, path: ref.path, side: ref.side } }); text = value.text; start = 1; } catch {} }
    if (current !== epoch || analysis?.id !== active.id) return;
    $('citation-title').textContent = (ref.path || ref.label) + (ref.ref ? ' · ' + ref.ref.slice(0, 12) : ''); $('citation-code').innerHTML = text.split('\n').map((value, index) => `<span class="${index + start === line ? 'source-highlight' : ''}">${index + start}  ${esc(value)}</span>`).join('\n'); $('citation-dialog').showModal();
  }
  $('load-pr').onclick = async () => {
    if (!$('read-consent').checked) return status('Confirm loading this PR into the local companion first.'); const current = epoch; $('load-pr').disabled = true;
    try {
      status('Loading bounded, commit-pinned source. No model call is being made.'); const result = await request({ operation: 'load-pr', readConsent: true, report }); if (current !== epoch) return;
      analysis = result.analysis; $('initial-review').hidden = false; $('initial-review').innerHTML = `<h2>${esc(analysis.title)}</h2><p>${esc(analysis.graph.baseRef.slice(0, 12))} → ${esc(analysis.graph.headRef.slice(0, 12))}</p><p>${esc(analysis.explanation?.summary || 'No prior model explanation is available. Ask a question below; configured source findings are shown separately.')}</p><p>${esc(result.reportStatus)}</p>${(analysis.findings || []).map((f) => `<p><strong>${esc(f.severity)}</strong> · ${esc(f.statement)}</p>`).join('')}<details><summary>Components and acquisition limits</summary>${analysis.graph.nodes.map((n) => `<p>${esc(n.label)} · ${esc(n.change)}</p>`).join('')}${analysis.warnings.map((w) => `<p>${esc(w)}</p>`).join('')}</details>`;
      $('source-picker').hidden = false; $('source-file').innerHTML = analysis.files.map((f) => `<option value="${esc(f.path)}">${esc(f.path)}</option>`).join('');
      if (!chat) chat = window.createReviewDebtChat($('extension-chat'), { getAnalysis: () => analysis, request: (operation, data) => request({ operation: 'chat', data: { ...data, operation } }), onCitation: citation, download }); else chat.refresh();
      workspaceView?.destroy();
      if (window.createReviewDebtWorkspace) {
        $('initial-review').hidden = true; $('extension-review-workspace').hidden = false;
        workspaceView = window.createReviewDebtWorkspace($('extension-review-workspace'), { instanceId: 'extension', getAnalysis: () => analysis,
          readSource: (reference) => request({ operation: 'chat', data: { operation: 'source', analysisId: analysis.id, path: reference.path, side: reference.side } }),
          request: (section, data) => request({ operation: 'review-view', data: { ...data, section } }), download,
          onSource: (reference) => { $('source-path').value = reference.path; void showSource(reference.ref === analysis.graph.baseRef ? 'before' : 'after', reference.path, reference.line); },
          onQuestion: (input) => chat.compose(input) });
        await workspaceView.open();
      }
      await chat.open(); if (staged) { chat.attach(staged); staged = undefined; } status('Loaded source into the local companion. Model requests require a prepared preview and explicit Send.');
    } catch (error) { if (current === epoch) status(error.message); } finally { if (current === epoch) $('load-pr').disabled = false; }
  };
  $('action-report').onchange = async () => { try { const file = $('action-report').files[0]; if (!file) { report = undefined; return; } if (file.size > 4000000) throw new Error('Action JSON is limited to 4 MB.'); report = JSON.parse(await file.text()); status('Action JSON selected locally. It will be checked against the loaded PR before reuse.'); } catch (error) { report = undefined; status(error.message); } };
  async function showSource(side, requestedPath, highlightedLine) { if (!analysis) return; const current = epoch, ticket = ++sourceEpoch; try { const value = await request({ operation: 'chat', data: { operation: 'source', analysisId: analysis.id, path: requestedPath || $('source-path').value.trim() || $('source-file').value, side } }); if (current !== epoch || ticket !== sourceEpoch) return; source = value; $('source-label').textContent = `${value.path} · ${value.side} · ${value.ref.slice(0, 12)}`; $('source-text').innerHTML = value.text.split('\n').map((line, index) => `<span class="${highlightedLine === index + 1 ? 'source-highlight' : ''}"><span class="source-number">${index + 1}  </span><span class="source-code-line" data-source-line="${index + 1}">${esc(line)}</span></span>`).join('\n'); } catch (error) { if (current === epoch && ticket === sourceEpoch) status(error.message); } }
  for (const side of ['before','after']) { $('view-' + side).onclick = () => void showSource(side); $('attach-' + side).onclick = () => { if (analysis) chat.attach({ kind: 'file', path: $('source-path').value.trim() || $('source-file').value, side }); }; }
  $('source-file').onchange = () => { $('source-path').value = ''; $('source-label').textContent = ''; sourceEpoch++; source = undefined; $('source-text').replaceChildren(); };
  $('source-path').oninput = () => { sourceEpoch++; source = undefined; $('source-label').textContent = ''; $('source-text').replaceChildren(); };
  $('attach-selection').onclick = () => {
    const selection = window.getSelection(); if (!source || !selection?.rangeCount || selection.isCollapsed) return status('Inspect a source revision and highlight its code first.');
    const range = selection.getRangeAt(0), first = range.startContainer.parentElement?.closest('.source-code-line'), last = range.endContainer.parentElement?.closest('.source-code-line');
    if (!first || !last || !$('source-text').contains(first) || !$('source-text').contains(last)) return status('Select code inside this pinned source view.');
    const offset = (element, node, position) => { const r = document.createRange(); r.selectNodeContents(element); r.setEnd(node, position); return r.toString().length + 1; };
    chat.attach({ kind: 'selection', path: source.path, side: source.side, startLine: Number(first.dataset.sourceLine), endLine: Number(last.dataset.sourceLine), startColumn: offset(first, range.startContainer, range.startOffset), endColumn: offset(last, range.endContainer, range.endOffset) });
  };
  $('citation-close').onclick = () => $('citation-dialog').close();
  $('disconnect').onclick = async () => { const current = ++epoch; clearPane(); view = undefined;
    try { await request({ operation: 'disconnect' }); if (current === epoch) status('Disconnected and cleared this pane. Saved local conversations, exports and model-provider records are separate copies.'); }
    catch (error) { if (current === epoch) status('Pane cleared; companion disconnect failed: ' + error.message); }
  };
  chrome.runtime.onMessage.addListener((message, sender) => { if (sender.id === chrome.runtime.id && message?.event === 'reviewdebt-context-changed') { void refresh(); } });
  void refresh();
})();
