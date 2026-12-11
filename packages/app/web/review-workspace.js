/* Shared local/extension investigation. Source and model text are always data. */
(() => {
  'use strict';
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const svgElement = (name, attributes = {}, text) => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', name);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const basename = (node) => (node.path || node.label).split('/').at(-1);
  const relationName = (value) => ({ imports: 'imports', calls: 'calls', resource_declares: 'declares', resource_references: 'references', resource_publishes: 'publishes', resource_subscribes: 'subscribes', resource_declared_consumer: 'declared consumer' }[value] || value.replaceAll('_', ' '));
  const palette = ['#2563eb', '#0f766e', '#7c3aed', '#c2410c', '#be123c', '#0369a1', '#4d7c0f', '#a21caf', '#475569', '#92400e', '#4338ca', '#9f1239'];

  // Deterministic ranks, including cycles, without a force simulation or DOM timing.
  function graphLayout(nodes, edges, viewportWidth) {
    const incoming = new Map(nodes.map((n) => [n.id, []]));
    const outgoing = new Map(nodes.map((n) => [n.id, []]));
    for (const edge of edges) {
      incoming.get(edge.target)?.push(edge.source);
      outgoing.get(edge.source)?.push(edge.target);
    }
    const ranks = new Map(), unresolved = new Set(nodes.map((n) => n.id));
    for (let pass = 0; unresolved.size && pass < nodes.length; pass++) {
      let progress = false;
      for (const node of nodes) {
        if (!unresolved.has(node.id)) continue;
        const parents = incoming.get(node.id) || [];
        if (!parents.length || parents.every((id) => ranks.has(id))) {
          ranks.set(node.id, Math.min(5, Math.max(-1, ...parents.map((id) => ranks.get(id))) + 1));
          unresolved.delete(node.id); progress = true;
        }
      }
      // Break a cycle at a stable node, then route its feedback edge separately.
      if (!progress) { const id = [...unresolved].sort()[0]; ranks.set(id, 0); unresolved.delete(id); }
    }
    const groups = new Map();
    for (const node of nodes) { const rank = ranks.get(node.id) || 0; const group = groups.get(rank) || []; group.push(node); groups.set(rank, group); }
    const maxRows = Math.max(1, ...[...groups.values()].map((group) => group.length));
    const maxRank = Math.max(0, ...ranks.values()), vertical = viewportWidth < 900 && maxRank >= 2;
    const height = vertical ? Math.max(330, (maxRank + 1) * 132 + 90) : Math.max(330, maxRows * 112 + 150), positions = new Map();
    for (const [rank, group] of groups) group.forEach((node, index) => positions.set(node.id, vertical
      ? { x: 40 + index * 220 + (maxRows - group.length) * 110, y: 45 + rank * 132 }
      : { x: 38 + rank * 242, y: 110 + index * 112 + (maxRows - group.length) * 56 }));
    return { positions, width: vertical ? Math.max(280, maxRows * 220 + 60) : Math.max(500, (maxRank + 1) * 242 + 52), height, vertical };
  }

  window.createReviewDebtWorkspace = (root, options) => {
    const lifecycle = new AbortController(), originColors = new Map();
    let disposed = false, epoch = 0, sourceEpoch = 0, view = 'graph', layer = 'files', component, focus, search = '', offset = 0;
    let nearby = false, changedOnly = !options.getAnalysis().repositorySnapshot, graph, overview, findings, ontology, tracking, navigation, selected, selectedEdge, sourceSide;
    let cameraViewport = { width: 700, height: 480 }, currentLayout, homeCamera;
    let searchTimer, camera = { zoom: 1, x: 0, y: 0 }, drag, suppressClick = false, history = [], historyAt = -1;
    const $ = (selector) => root.querySelector(selector);
    const notice = (text) => { if (!disposed) $('[data-review-notice]').textContent = text; };
    const call = (section, data = {}) => options.request(section, { analysisId: options.getAnalysis().id, ...data });
    const color = (id) => {
      if (!originColors.has(id)) {
        const index = originColors.size;
        originColors.set(id, index < palette.length ? palette[index] : `hsl(${Math.round(index * 137.508) % 360} 65% 36%)`);
      }
      return originColors.get(id);
    };
    const originDot = (id) => `<svg class="review-origin-dot" viewBox="0 0 8 8" aria-hidden="true"><circle cx="4" cy="4" r="3.5" fill="${color(id)}"/></svg>`;
    root.classList.add('review-investigation-root');
    root.innerHTML = `
      <section class="review-overview" data-review-overview></section>
      <nav class="review-view-tabs" aria-label="Review workspace views">
        <button type="button" data-review-tab="graph" aria-pressed="true">${options.getAnalysis().repositorySnapshot ? 'Explore repository' : 'Explore changes'}</button>
        <button type="button" data-review-tab="findings" aria-pressed="false">Review questions</button>
        <button type="button" data-review-tab="ontology" aria-pressed="false">Ontology</button>
        <button type="button" data-review-tab="tracking" aria-pressed="false">Review debt</button>
      </nav>
      <div class="review-tools">
        <div class="review-history"><button type="button" data-review-back aria-label="Back in review navigation" disabled>← Back</button><button type="button" data-review-forward aria-label="Forward in review navigation" disabled>Forward →</button></div>
        <label>Map view<select data-review-layer aria-label="Map layer"></select></label>
        <button type="button" data-review-ask>${options.getAnalysis().repositorySnapshot ? 'Ask about this repository' : 'Ask about this change'}</button>
      </div>
      <div class="review-breadcrumb" data-review-breadcrumb></div>
      <p class="review-coach">Choose a file → follow its colored arrows → inspect the source. Click a node to inspect it; focus its connections to continue. Drag the background to pan; Fit shows the whole chain.</p>
      <p data-review-notice role="status"></p>
      <nav class="review-panel-tabs" aria-label="Investigation panels"><button type="button" data-review-panel="files" aria-pressed="false">Files</button><button type="button" data-review-panel="map" aria-pressed="true">Map</button><button type="button" data-review-panel="details" aria-pressed="false">Source / details</button></nav>
      <div class="review-investigation" data-review-layout data-panel="map">
        <aside class="review-file-nav" data-review-files></aside>
        <section class="review-map-panel"><div data-review-content></div><div class="review-pagination"><button type="button" data-review-prev>Previous</button><span data-review-page></span><button type="button" data-review-next>Next</button></div></section>
        <aside data-review-detail class="review-detail" aria-label="Selected source and relationship details"><p>Select a file or arrow to inspect its evidence.</p></aside>
      </div>`;

    const paneWidth = () => $('[data-review-layout]').clientWidth || root.clientWidth || 700;
    function showPanel(panel) {
      $('[data-review-layout]').dataset.panel = panel;
      root.querySelectorAll('[data-review-panel]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.reviewPanel === panel)));
      if (paneWidth() < 600) $('.review-panel-tabs').scrollIntoView?.({ block: 'start' });
    }
    function sourceButton(reference) {
      return `<button type="button" class="semantic-citation" data-review-source="${esc(JSON.stringify(reference))}">${esc(reference.path)}:${reference.line} · ${esc(reference.ref.slice(0, 12))}</button>`;
    }
    function renderOverview() {
      $('[data-review-layer]').innerHTML = overview.graphLayers.map((item) => `<option value="${esc(item.id)}">${esc(item.label)}</option>`).join('');
      $('[data-review-layer]').value = layer;
      const repository = !!overview.repositorySummary, coverage = overview.sourceCoverage, checks = overview.validation?.checks || [], owners = [...new Set((overview.ownership?.files || []).flatMap((f) => f.owners))];
      $('[data-review-overview]').innerHTML = `
        <div class="review-scope-strip"><span class="review-scope-title">${repository ? 'Repository inventory' : overview.demo ? 'Synthetic example' : 'Pinned review'}</span><span><strong>${overview.repositorySummary?.files ?? overview.metrics.changedFiles}</strong> ${repository ? 'current files' : 'changed files'}</span><span><strong>${overview.repositorySummary?.components ?? overview.metrics.changedComponents}</strong> components</span><span><strong>${overview.findingCount}</strong> findings</span><span>${coverage ? `${coverage.after.loaded}/${coverage.after.eligible} paths indexed` : 'Indexed scope only'}</span><span class="review-attention">${repository ? 'inventory, no change-risk verdict' : esc(overview.attention.level)+' static attention'}</span></div>
        <p class="review-interpretation">${esc(overview.explanation?.summary || overview.interpretation)}</p>
        <details><summary>Source observations, validation and limits</summary>
          <p class="mono">${repository ? 'Current source · '+esc(overview.headRef.slice(0,12)) : esc(overview.baseRef.slice(0, 12))+' → '+esc(overview.headRef.slice(0, 12))}</p>
          ${(overview.changes || []).map((text) => `<p>${esc(text)}</p>`).join('') || '<p>No supported declaration/contract summary is available. Inspect source; no model explanation is implied.</p>'}
          <p>${esc(overview.attention.reasons.join(' '))}</p>
          <p>Declared owners: ${esc(owners.slice(0, 12).join(', ') || 'unknown or unassigned')}. Declarations do not establish approval.</p>
          ${(overview.ownership?.limitations || []).map((text) => `<p>${esc(text)}</p>`).join('')}
          <p>Head-bound check observations: ${esc(overview.validation?.status || 'unavailable')}; ${checks.length} acquired. This does not establish coverage.</p>
          ${checks.slice(0, 12).map((check) => `<p>${esc(check.name)} · ${esc(check.conclusion || check.status)}</p>`).join('')}
          ${[...(overview.validation?.warnings || []), ...overview.limits].map((text) => `<p>${esc(text)}</p>`).join('')}
        </details>`;
    }
    function snapshot() { return { layer, component, focus, changedOnly, offset, search, nearby }; }
    function remember() {
      history = history.slice(0, historyAt + 1); history.push(snapshot()); historyAt = history.length - 1;
      $('[data-review-back]').disabled = historyAt < 1; $('[data-review-forward]').disabled = true;
    }
    function navigate(patch) {
      ({ layer, component, focus, changedOnly, offset, search, nearby } = { ...snapshot(), ...patch });
      showPanel('map'); selected = undefined; selectedEdge = undefined; sourceEpoch++; camera = { zoom: 1, x: 0, y: 0 }; remember(); void refresh();
    }
    function breadcrumbs() {
      $('[data-review-layer]').value = layer;
      $('[data-review-breadcrumb]').innerHTML = `<button type="button" data-review-all>${options.getAnalysis().repositorySnapshot ? 'Repository source' : 'PR changes'}</button><span> / </span>${esc(component ? graph?.component?.label || component.replace(/^component:/, '') : graph?.layer?.label || 'Source')}<span> / </span><strong>${esc(selected ? basename(selected) : 'Choose a file')}</strong>`;
      $('[data-review-back]').disabled = historyAt < 1;
      $('[data-review-forward]').disabled = historyAt >= history.length - 1;
    }
    function pagination(page) {
      $('[data-review-page]').textContent = `${page.displayed} displayed · ${page.total} matching`;
      $('[data-review-prev]').disabled = page.offset === 0; $('[data-review-next]').disabled = page.next === null;
    }
    function renderFiles() {
      const typing = document.activeElement?.matches('[data-review-search]');
      const selectionStart = typing ? document.activeElement.selectionStart : null;
      const panel = $('[data-review-files]');
      panel.hidden = view !== 'graph' || layer !== 'files';
      if (panel.hidden || !navigation) return;
      panel.innerHTML = `<div class="review-file-heading"><strong>${changedOnly ? 'Changed files' : 'Source files'}</strong><span>${navigation.page.total}</span></div>
        <label class="review-file-search">Find a file<input type="search" data-review-search aria-label="Find component or file" maxlength="200" placeholder="Path or filename…" value="${esc(search)}"></label>
        <label class="review-unchanged"><input type="checkbox" data-review-unchanged ${changedOnly ? '' : 'checked'}> Include unchanged source</label>
        <nav aria-label="Files in this review">${navigation.files.map((file) => `<button type="button" class="review-file-item" data-review-file="${esc(file.id)}" aria-current="${file.id === selected?.id}"><span class="review-file-state ${esc(file.change)}">${esc(file.change === 'unchanged' ? 'context' : file.change)}</span><strong>${esc(basename(file))}</strong><span class="review-file-path">${esc(file.path)}</span></button>`).join('') || '<p>No matching indexed files. Clear the search or include unchanged source.</p>'}</nav>`;
      if (typing) { const input = $('[data-review-search]'); input.focus(); if (selectionStart !== null) input.setSelectionRange(selectionStart, selectionStart); }
      pagination(navigation.page);
    }
    function renderInspector(node) {
      const panel = $('[data-review-detail]'); panel.hidden = false;
      const reference = node.after || node.before;
      panel.innerHTML = `<div class="review-inspector-heading">${originDot(node.id)}<span>${esc(node.kind)} · ${esc(node.change)}</span></div>
        <h3>${esc(basename(node))}</h3><p class="review-inspector-path">${esc(node.path || node.label)}</p>
        <div class="review-inspector-actions">${node.path ? '<button type="button" data-review-focus>Focus connections</button><button type="button" data-review-open-file>Full file / diff ↗</button><button type="button" data-review-ask-file>Ask about this file</button>' : ''}</div>
        <p class="review-inspector-hint">Matching colors identify each arrow’s source node. Arrowheads point toward its destination.</p>
        ${reference && node.path ? `<div class="review-source-tabs"><button type="button" data-review-side="before" ${node.before ? '' : 'disabled'}>Before</button><button type="button" data-review-side="after" ${node.after ? '' : 'disabled'}>After</button></div><div data-review-code aria-live="polite">Loading pinned source…</div>` : '<p>This entity has no directly readable file. Inspect a relationship for its source evidence.</p>'}
        <div data-review-selected-relations></div>`;
      renderSelectedRelations(node);
      if (reference && node.path) void readSource(node, node.after ? 'after' : 'before');
    }
    function renderSelectedRelations(node) {
      const connected = graph.edges.filter((edge) => edge.source === node.id || edge.target === node.id);
      $('[data-review-selected-relations]').innerHTML = `<h4>${connected.length} visible connections</h4>${connected.map((edge) => {
        const source = graph.nodes.find((item) => item.id === edge.source), target = graph.nodes.find((item) => item.id === edge.target);
        return `<button type="button" class="review-relation-row" data-review-edge="${esc(edge.id)}">${originDot(edge.source)}<span>${esc(basename(source))} <strong>${esc(relationName(edge.relation))} →</strong> ${esc(basename(target))}</span></button>`;
      }).join('') || '<p>No represented connection in this view. This does not establish isolation.</p>'}`;
    }
    async function readSource(node, side) {
      sourceSide = side; const ticket = ++sourceEpoch, captured = epoch;
      const reference = node[side];
      if (!reference || !options.readSource) { $('[data-review-code]').textContent = 'Use Full file / diff to inspect the pinned source.'; return; }
      $('[data-review-code]').textContent = 'Loading pinned source…';
      try {
        const value = await options.readSource({ ...reference, side });
        if (disposed || captured !== epoch || ticket !== sourceEpoch || selected?.id !== node.id) return;
        const lines = value.text.split('\n'), anchor = Math.max(1, node.changeLocation?.[side] || reference.line || 1), start = Math.max(1, anchor - 3), end = Math.min(lines.length, start + 23);
        $('[data-review-code]').innerHTML = `<p class="review-code-location">${esc(side)} · ${esc(value.ref.slice(0, 12))} · lines ${start}–${end} of ${lines.length}</p><pre class="review-code">${lines.slice(start - 1, end).map((text, index) => `<span class="${start + index === anchor ? 'review-code-anchor' : ''}"><i>${start + index}</i>${esc(text)}</span>`).join('')}</pre><p class="quiet small">Bounded excerpt. Open the full file/diff for complete context.</p>`;
        root.querySelectorAll('[data-review-side]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.reviewSide === side)));
      } catch (error) { if (!disposed && captured === epoch && ticket === sourceEpoch) $('[data-review-code]').textContent = error.message; }
    }
    function selectNode(id) {
      const node = graph.nodes.find((item) => item.id === id); if (!node) return;
      if (node.kind === 'component') { navigate({ layer: 'files', component: node.id, focus: undefined, changedOnly: false, offset: 0 }); return; }
      selected = node; selectedEdge = undefined; renderInspector(node); renderFiles(); breadcrumbs(); highlight();
      if (paneWidth() < 600) showPanel('details');
      notice(`Selected ${node.path || node.label}. Inspect its source or focus its connections to continue.`);
    }
    function selectEdge(id) {
      const edge = graph.edges.find((item) => item.id === id); if (!edge) return;
      selectedEdge = edge; sourceEpoch++;
      const source = graph.nodes.find((node) => node.id === edge.source), target = graph.nodes.find((node) => node.id === edge.target);
      $('[data-review-detail]').hidden = false;
      $('[data-review-detail]').innerHTML = `<div class="review-inspector-heading">${originDot(edge.source)}<span>${esc(relationName(edge.relation))} · ${esc(edge.change)}</span></div><h3>${esc(basename(source))} → ${esc(basename(target))}</h3><p>${esc(source.path || source.label)} <strong>${esc(relationName(edge.relation))}</strong> ${esc(target.path || target.label)}.</p><p>${edge.represented} source relationships represented. This is not an observed runtime call.</p><div class="review-inspector-actions"><button type="button" data-review-inspect-node="${esc(source.id)}">Inspect source file</button><button type="button" data-review-inspect-node="${esc(target.id)}">Inspect destination</button></div><h4>Pinned evidence</h4>${edge.evidence.map(sourceButton).join('') || '<p>No line evidence supplied by this adapter.</p>'}`;
      highlight(); notice(`Following ${source.path || source.label} → ${target.path || target.label}. The matching color identifies the source.`);
      if (paneWidth() < 600) showPanel('details');
    }
    function visibleTrace(start) {
      const visited = new Set([start]), active = new Set();
      for (const direction of ['source', 'target']) {
        const queue = [start], seen = new Set(queue);
        for (let at = 0; at < queue.length; at++) for (const edge of graph.edges) if (edge[direction] === queue[at]) {
          active.add(edge.id); const next = edge[direction === 'source' ? 'target' : 'source']; visited.add(next);
          if (!seen.has(next)) { seen.add(next); queue.push(next); }
        }
      }
      return { visited, active };
    }
    function highlight(hover) {
      const origin = hover || selectedEdge?.source || selected?.id;
      const trace = origin ? visibleTrace(origin) : undefined;
      root.querySelectorAll('[data-review-node]').forEach((node) => {
        node.classList.toggle('is-selected', node.dataset.reviewNode === selected?.id);
        node.classList.toggle('is-muted', !!trace && !trace.visited.has(node.dataset.reviewNode));
      });
      root.querySelectorAll('svg [data-review-edge]').forEach((edge) => {
        edge.classList.toggle('is-selected', edge.dataset.reviewEdge === selectedEdge?.id);
        edge.classList.toggle('is-muted', !!trace && !trace.active.has(edge.dataset.reviewEdge));
      });
    }
    function updateCamera() {
      const group = $('[data-review-camera]'); if (group) group.setAttribute('transform', `translate(${camera.x} ${camera.y}) scale(${camera.zoom})`);
      const label = $('[data-review-camera-status]'); if (label) label.textContent = `${Math.round(camera.zoom * 100)}%`;
    }
    function renderGraph() {
      $('[data-review-layout]').dataset.mode = layer === 'files' ? 'files' : 'map';
      $('[data-review-detail]').hidden = false;
      $('[data-review-content]').innerHTML = `<div class="review-graph-controls"><div><strong>${esc(graph.layer.label)}</strong><span>${graph.nodes.length} visible nodes · ${graph.edges.length} connections</span></div><div class="review-camera-tools">${layer === 'files' && graph.coverage.omittedNeighbors ? '<button type="button" data-review-nearby>+ '+graph.coverage.omittedNeighbors+' nearby</button>' : ''}<button type="button" data-review-zoom="out" aria-label="Zoom review map out">−</button><span data-review-camera-status>100%</span><button type="button" data-review-zoom="in" aria-label="Zoom review map in">+</button><button type="button" data-review-zoom="fit">Fit</button><button type="button" data-review-zoom="reset">Reset</button></div></div>
        ${layer !== 'files' ? '<label class="review-map-search">Find component or resource<input type="search" data-review-search aria-label="Find component or file" maxlength="200" value="'+esc(search)+'"></label>' : ''}
        <div class="review-map-scroll"><svg class="review-map" role="group" aria-label="Source relationship map"><title>Directed source relationships. Colors match the originating node; arrowheads point to the destination. Drag empty space to pan.</title></svg></div>
        <div class="review-arrow-key"><span><b>→</b> imports</span><span><b>⇢</b> calls / other relation</span><span><b>┄→</b> removed</span><span>Drag background to pan · Ctrl/⌘ + wheel to zoom</span></div>
        <div class="review-origin-key" aria-label="Arrow colors by originating node">${[...new Set(graph.edges.map((edge) => edge.source))].slice(0, 12).map((id) => `<button type="button" data-review-inspect-node="${esc(id)}">${originDot(id)}${esc(basename(graph.nodes.find((node) => node.id === id)))}</button>`).join('')}</div>
        <details class="review-map-limits"><summary>Displayed scope and relationship list</summary><p>${esc(graph.coverage.note)}</p><p>${graph.coverage.displayedRelationships} of ${graph.coverage.indexedRelationships} indexed relationships represented here.${graph.coverage.omittedNeighbors ? ' '+graph.coverage.omittedNeighbors+' direct neighbors omitted; choose another file to focus.' : ''}</p>${graph.edges.map((edge) => `<button type="button" class="review-relation-row" data-review-edge="${esc(edge.id)}">${esc(basename(graph.nodes.find((n) => n.id === edge.source)))} → ${esc(basename(graph.nodes.find((n) => n.id === edge.target)))} · ${esc(relationName(edge.relation))}</button>`).join('')}</details>`;
      const svg = $('.review-map');
      const containerWidth = paneWidth();
      // A tab can refresh while its map is hidden. Measure the containing pane
      // rather than substituting desktop dimensions for a zero-sized SVG.
      const fallbackWidth = containerWidth < 600 ? containerWidth - 2 : layer === 'files'
        ? containerWidth - (containerWidth > 1000 ? 180 + 280 + 24 : 170 + 12) - 2
        : containerWidth - (containerWidth > 1000 ? 280 + 12 : 0) - 2;
      const viewportWidth = svg.clientWidth || Math.max(260, fallbackWidth);
      const layout = graphLayout(graph.nodes, graph.edges, viewportWidth), positions = layout.positions;
      svg.classList.toggle('review-map-compact', layout.height <= 400);
      cameraViewport = { width: viewportWidth, height: svg.clientHeight || (layout.height <= 400 ? 360 : containerWidth < 600 ? 430 : 600) };
      currentLayout = layout;
      svg.setAttribute('viewBox', `0 0 ${cameraViewport.width} ${cameraViewport.height}`);
      const anchor = positions.get(graph.focus) || positions.values().next().value || { x: 0, y: 0 };
      const initialZoom = graph.nodes.length <= 8 && cameraViewport.width >= 600 ? Math.min(1, (cameraViewport.width - 30) / layout.width, (cameraViewport.height - 30) / layout.height) : Math.min(1, (cameraViewport.width - 30) / Math.min(layout.width, 700));
      homeCamera = { zoom: initialZoom, x: (cameraViewport.width - layout.width * initialZoom) / 2, y: layout.height * initialZoom <= cameraViewport.height ? (cameraViewport.height - layout.height * initialZoom) / 2 : cameraViewport.height / 2 - (anchor.y + 40) * initialZoom };
      camera = { ...homeCamera };
      const defs = svgElement('defs'), group = svgElement('g', { 'data-review-camera': '' }); svg.append(defs, group);
      const parallelCounts = new Map(), parallelDrawn = new Map();
      for (const edge of graph.edges) { const pair = JSON.stringify([edge.source, edge.target]); parallelCounts.set(pair, (parallelCounts.get(pair) || 0) + 1); }
      graph.edges.forEach((edge, index) => {
        const from = positions.get(edge.source), to = positions.get(edge.target); if (!from || !to) return;
        const origin = color(edge.source), markerId = `review-arrow-${options.instanceId}-${index}`;
        const marker = svgElement('marker', { id: markerId, viewBox: '0 0 12 12', refX: 10, refY: 6, markerWidth: 8, markerHeight: 8, orient: 'auto' });
        marker.append(svgElement('path', { d: 'M1 1 L10 6 L1 11', fill: edge.relation === 'imports' ? origin : 'none', stroke: origin, 'stroke-width': 1.8 })); defs.append(marker);
        const forward = layout.vertical ? to.y > from.y : to.x > from.x;
        let startX = layout.vertical ? from.x + 95 : from.x + (forward ? 190 : 95), startY = layout.vertical ? from.y + (forward ? 80 : 40) : from.y + (forward ? 40 : 0);
        let endX = layout.vertical ? to.x + 95 : to.x + (forward ? 0 : 95), endY = layout.vertical ? to.y + (forward ? 0 : 40) : to.y + (forward ? 40 : 0);
        const pair = JSON.stringify([edge.source, edge.target]), occurrence = parallelDrawn.get(pair) || 0;
        parallelDrawn.set(pair, occurrence + 1);
        const separation = (occurrence - ((parallelCounts.get(pair) || 1) - 1) / 2) * 14;
        if (layout.vertical) { startX += separation; endX += separation; } else { startY += separation; endY += separation; }
        const lane = 24 + index % 5 * 9;
        const path = layout.vertical
          ? forward ? `M${startX} ${startY} C${startX} ${startY+30} ${endX} ${endY-30} ${endX} ${endY}` : `M${startX} ${startY} C${Math.min(startX,endX)-lane-80} ${startY} ${Math.min(startX,endX)-lane-80} ${endY} ${endX} ${endY}`
          : forward ? `M${startX} ${startY} C${startX+40} ${startY} ${endX-40} ${endY} ${endX} ${endY}` : `M${startX} ${startY} C${startX} ${Math.min(startY,endY)-lane-30} ${endX} ${Math.min(startY,endY)-lane-30} ${endX} ${endY}`;
        const source = graph.nodes.find((node) => node.id === edge.source), target = graph.nodes.find((node) => node.id === edge.target);
        const link = svgElement('g', { role: 'button', tabindex: 0, class: 'review-map-edge', 'aria-label': `${basename(source)} ${relationName(edge.relation)} ${basename(target)}, ${edge.change}`, 'data-review-edge': edge.id, 'data-origin': edge.source });
        link.append(svgElement('path', { d: path, fill: 'none', stroke: 'transparent', 'stroke-width': 18 }), svgElement('path', { d: path, fill: 'none', stroke: origin, 'stroke-width': 2.3, 'stroke-dasharray': edge.change === 'removed' ? '8 5' : edge.relation === 'imports' ? 'none' : '3 4', 'marker-end': `url(#${markerId})`, 'data-review-arrow': '' }));
        const labelX = layout.vertical ? (forward ? (startX + endX) / 2 + 29 : Math.min(startX,endX)-lane-50) : (startX + endX) / 2, labelY = layout.vertical ? (startY+endY)/2 : forward ? (startY + endY) / 2 - 8 : Math.min(startY, endY) - lane - 15;
        link.append(svgElement('rect', { x: labelX - 27, y: labelY - 11, width: 54, height: 17, rx: 4, fill: '#fff', opacity: .95 }), svgElement('text', { x: labelX, y: labelY+1, 'text-anchor': 'middle', 'font-size': 10, fill: origin }, relationName(edge.relation).slice(0, 14))); group.append(link);
      });
      graph.nodes.forEach((node) => {
        const point = positions.get(node.id), nodeGroup = svgElement('g', { role: 'button', tabindex: 0, class: 'review-map-node', 'data-review-node': node.id, 'aria-label': `Inspect ${node.kind} ${node.path || node.label}`, transform: `translate(${point.x} ${point.y})` });
        nodeGroup.append(svgElement('rect', { width: 190, height: 80, rx: 9, fill: '#fff', stroke: node.change === 'unchanged' ? '#cbd5e1' : '#d8a740', 'stroke-width': 1.6 }), svgElement('circle', { cx: 174, cy: 17, r: 4, fill: color(node.id) }), svgElement('text', { x: 12, y: 19, class: 'review-node-kind' }, node.change === 'unchanged' ? 'CONTEXT' : node.change.toUpperCase()+' '+node.kind.toUpperCase()));
        const name = basename(node), label = name.length > 25 ? name.slice(0, 22)+'…' : name;
        nodeGroup.append(svgElement('text', { x: 12, y: 41, class: 'review-node-title' }, label), svgElement('text', { x: 12, y: 62, class: 'review-node-path' }, (node.path?.slice(0, -(name.length + 1)) || node.component || '').slice(-27)), svgElement('title', {}, `${node.path || node.label} · ${node.change}`)); group.append(nodeGroup);
      });
      if (layer !== 'files') pagination(graph.page);
      updateCamera();
      const initial = graph.nodes.find((node) => node.id === selected?.id) || graph.nodes.find((node) => node.id === graph.focus) || graph.nodes.find((node) => node.path);
      if (initial && initial.kind !== 'component') { selected = initial; renderInspector(initial); }
      else { selected = undefined; $('[data-review-detail]').innerHTML = '<h3>Explore the map</h3><p>Select a component to open its files. Select an arrow to inspect its source and destination.</p>'; }
      renderFiles(); breadcrumbs(); highlight();
    }
    function renderFindings() {
      $('[data-review-files]').hidden = true; $('[data-review-layout]').dataset.mode = 'map';
      $('[data-review-content]').innerHTML = findings.findings.map((finding) => `<article class="finding"><span class="severity">${esc(finding.severity)} · ${esc(finding.kind)} · ${esc(finding.lifecycle || 'current')}</span><h3>${esc(finding.statement)}</h3><p>${esc(finding.validation || finding.assumption || 'Interpretation; inspect its evidence.')}</p>${finding.sources.slice(0, 5).map(sourceButton).join('')}${finding.disposition ? `<p>Decision: ${esc(finding.disposition.state)} · ${esc(finding.disposition.reviewer)} · ${esc(finding.disposition.reason)}</p>` : ''}<button type="button" data-review-decision="${esc(finding.id)}">Record local decision</button></article>`).join('') || '<p>No matching retained finding. This is not evidence that the PR is safe.</p>';
      pagination(findings.page);
    }
    function renderOntology() {
      $('[data-review-files]').hidden = true; $('[data-review-detail]').hidden = true; $('[data-review-layout]').dataset.mode = 'ontology';
      $('[data-review-content]').innerHTML = `<h3>Represented source vocabulary</h3><p>${esc(ontology.note)}</p><table class="data-table"><thead><tr><th>Entity</th><th>Meaning</th><th>Count</th></tr></thead><tbody>${ontology.entityTypes.map((item) => `<tr><td>${esc(item.name)}</td><td>${esc(item.description)}</td><td>${item.count}</td></tr>`).join('')}</tbody></table><table class="data-table"><thead><tr><th>Relation</th><th>Meaning</th></tr></thead><tbody>${ontology.relationTypes.map((item) => `<tr><td>${esc(item.name)}</td><td>${esc(item.description)}</td></tr>`).join('')}</tbody></table><button type="button" data-review-export-ontology>Export ontology vocabulary</button>`;
      $('[data-review-page]').textContent = 'Indexed source vocabulary, not complete runtime semantics.'; $('[data-review-prev]').disabled = true; $('[data-review-next]').disabled = true;
    }
    const scoreLabel = (score) => score.value === null ? `${score.status} · ${score.lower}–${score.upper}` : `${score.value}/100`;
    function renderTracking() {
      const snapshot = tracking.snapshot, current = snapshot.population === 'current', c = snapshot.counts, historyScope = tracking.history?.scopes.find(item => item.scope === snapshot.scope);
      $('[data-review-files]').hidden = true; $('[data-review-detail]').hidden = true;
      $('[data-review-layout]').dataset.mode = 'ontology'; showPanel('map');
      const metrics = [
        [current ? 'Current eligible source' : 'Added / deleted source', current ? c.currentSourceLines : `${c.addedSourceLines} / ${c.deletedSourceLines}`],
        ['Declared AI / human / unknown', `${c.aiLines} / ${c.humanAttributedLines} / ${c.attributionUnknownLines}`],
        ['Human review evidence / no record / unknown', `${c.reviewEvidenceLines} / ${c.noReviewEvidenceLines} / ${c.reviewUnknownLines}`],
        ['AI with no human review record / unknown review', `${c.aiWithoutReviewEvidenceLines} / ${c.aiReviewUnknownLines}`],
        ['Covered / uncovered / unknown', `${c.coveredChangedLines} / ${c.uncoveredChangedLines} / ${c.coverageUnknownLines}`],
        ['Uninstrumented (uncertain)', c.nonInstrumentedChangedLines], ['Verified non-executable', c.nonExecutableChangedLines ?? 0],
        ['AI + no review record + uncovered (overlap)', c.aiNoReviewAndUncoveredLines]
      ];
      $('[data-review-content]').innerHTML = `<section class="review-debt"><h3>${current ? 'Repository meter · current source' : 'Review debt · recorded evidence gaps'}</h3>
        <p class="review-debt-index"><strong>${esc(scoreLabel(snapshot.score))}</strong></p><p>Higher means more recorded gaps. Missing inputs remain unknown. This index is separate from the original triage score.</p>
        <table class="data-table"><thead><tr><th>Observation</th><th>${current ? 'Current source lines' : 'Added source lines'}</th></tr></thead><tbody>${metrics.map(([label, value]) => `<tr><td>${esc(label)}</td><td>${esc(value)}</td></tr>`).join('')}</tbody></table>
        <p>Policy ${esc(snapshot.score.policy.id)} v${snapshot.score.policy.version} · review ${snapshot.score.policy.reviewWeight}% · coverage ${snapshot.score.policy.coverageWeight}%. ${esc(snapshot.score.note)}</p>
        <p>Head ${esc(snapshot.headRef.slice(0, 12))} · observed ${esc(snapshot.observedAt)} · eligibility ${esc(snapshot.sourcePolicy.id)} v${snapshot.sourcePolicy.version} · source ${snapshot.sourceComplete ? 'complete' : 'incomplete'}.</p>
        <div class="review-debt-actions"><label>Import evidence JSON (local, up to 4 MB)<input type="file" accept="application/json,.json" data-review-debt-import></label><button type="button" data-review-debt-template>Download source bindings</button><button type="button" data-review-debt-export>Export displayed page</button><button type="button" data-review-debt-record ${tracking.readOnly ? 'disabled' : ''}>Record observation locally</button></div>
        <p>${esc(tracking.note)}</p>
        ${tracking.activity ? `<h4>Historical activity · separate from current evidence</h4><p>${tracking.activity.activity.observedCommits} observed commits · ${tracking.activity.activity.sourceAddedLines} source additions / ${tracking.activity.activity.sourceDeletedLines} deletions. Policy ${esc(tracking.activity.target.policy)} · ${tracking.activity.target.complete ? 'complete requested window' : 'incomplete or bounded window'}. Repeated edits count as activity. Showing the latest ${tracking.activity.displayed} commits; the CLI exports the complete acquired window.</p><table class="data-table"><thead><tr><th>Commit</th><th>Subject</th><th>Source + / −</th></tr></thead><tbody>${tracking.activity.commits.map(commit=>`<tr><td>${esc(commit.ref.slice(0,12))}</td><td>${esc(commit.subject)}${commit.boundary ? ' (unavailable parent; churn unknown)' : ''}</td><td>${commit.sourceAddedLines} / ${commit.sourceDeletedLines}</td></tr>`).join('')}</tbody></table>` : ''}
        <details><summary>Input provenance and limitations</summary>${snapshot.evidence.map(item => `<p>${esc(item.channel)} · ${esc(item.status)} · ${esc(item.producer)} · ${esc(item.observedAt)}<br>SHA-256 ${esc(item.digest)}<br>${esc(item.notes.join(' '))}</p>`).join('')}${snapshot.limitations.map(item => `<p>${esc(item)}</p>`).join('')}</details>
        <h4>${current ? 'Current source and evidence' : 'Changed source and gaps'}</h4><p>Each link opens pinned source. Counts can overlap; they are not added again to the index.</p>
        ${snapshot.files.slice(0, 100).map(file => `<article class="review-debt-file"><strong>${esc(file.path)}</strong><p>${file.counts.currentSourceLines ?? file.counts.addedSourceLines} ${current ? 'current source lines' : 'added'} · ${file.counts.noReviewEvidenceLines} without a review record · ${file.counts.uncoveredChangedLines} uncovered · ${file.counts.coverageUnknownLines} unknown coverage.</p>${file.ranges.slice(0, 12).map(range => `<span>${esc(range.kind.replaceAll('-', ' '))} ${sourceButton({ path: file.path, side: 'after', ref: snapshot.headRef, line: range.startLine, endLine: range.endLine })}</span>`).join('')}${file.ranges.length > 12 || file.omittedRanges ? '<p>Use the CLI for the full retained ranges.</p>' : ''}</article>`).join('')}
        ${snapshot.files.length > 100 ? '<p>First 100 files shown. Export contains all retained file metrics.</p>' : ''}
        <h4>Observation history for this scope</h4><p>${historyScope ? `${historyScope.observations} retained observations · ${historyScope.omittedEntries} older observations omitted by retention · ${historyScope.hiddenEntries || 0} retained rows outside this view · age ${historyScope.ageSeconds}s since first local observation` : 'No recorded observations yet.'}. Dates describe observations, not past PR creation time.</p>
        <table class="data-table"><thead><tr><th>Observed</th><th>Head</th><th>Index</th><th>AI lines</th><th>No review record</th><th>Uncovered</th></tr></thead><tbody>${(historyScope?.entries || []).map(entry => `<tr><td>${esc(entry.observedAt)}</td><td>${esc(entry.headRef.slice(0, 12))}</td><td>${esc(scoreLabel(entry.score))}</td><td>${entry.counts.aiLines}</td><td>${entry.counts.noReviewEvidenceLines}</td><td>${entry.counts.uncoveredChangedLines}</td></tr>`).join('')}</tbody></table>
        <p>${current ? 'Repository baseline: '+(tracking.history?.aggregate.currentSourceLines ?? 0)+' current source lines in the latest recorded observation.' : 'Repository: '+(tracking.history?.openScopes ?? 0)+' open change scopes; '+(tracking.history?.aggregate.addedSourceLines ?? 0)+' added source lines in latest observations.'} ${current ? 'Current source and historical activity have separate units.' : 'Totals count one latest observation per open scope; shared lines across scopes can overlap.'} ${historyScope?.comparable ? `Index change: ${historyScope.scoreDelta ?? 'unknown'}.` : 'No comparable prior policy result.'}</p></section>`;
      $('[data-review-page]').textContent = 'No model call or GitHub write. Recording is explicit.';
      pagination(tracking.page);
    }
    async function refresh() {
      const captured = ++epoch; sourceEpoch++; notice('Loading the pinned investigation…');
      try {
        let result, files;
        if (view === 'graph' && layer === 'files') [result, files] = await Promise.all([call('graph', { layer, component, focus, nearby }), call('files', { component, search, offset, limit: 40, changedOnly })]);
        else result = await call(view, { layer, component, search, offset, limit: 40 });
        if (disposed || captured !== epoch) return;
        root.dataset.reviewView = view;
        if (view === 'graph') { selectedEdge = undefined; graph = result; navigation = files; if (graph.focus) focus = graph.focus; renderGraph(); }
        else if (view === 'findings') { findings = result; renderFindings(); }
        else if (view === 'tracking') { tracking = result; renderTracking(); }
        else { ontology = result; renderOntology(); }
        root.querySelectorAll('[data-review-tab]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.reviewTab === view)));
        notice(view === 'tracking' ? 'Evidence is tied to this exact head and source. Unknown inputs do not become zero debt.' : 'Follow the arrowhead from source to destination. Colors identify the source node, not risk; labels describe the relationship. Select to trace the visible chain. No model call is made by this view.');
      } catch (error) { if (!disposed && captured === epoch) notice(error.message); }
    }
    function decision(id) {
      $('[data-review-detail]').hidden = false;
      if (paneWidth() < 600) showPanel('details');
      $('[data-review-detail]').innerHTML = '<form data-review-decision-form><h3>Record a local reviewer decision</h3><label>Decision<select name="state"><option value="acknowledged">Acknowledged</option><option value="dismissed">Dismissed with reason</option><option value="open">Reopen</option></select></label><label>Reviewer<input name="reviewer" required maxlength="200"></label><label>Reason<textarea name="reason" maxlength="2000"></textarea></label><p>Records intent, not validation.</p><button type="submit">Save local decision</button></form>';
      $('[data-review-decision-form]').onsubmit = async (event) => { event.preventDefault(); const captured = epoch; try { await call('decision', { findingId: id, ...Object.fromEntries(new FormData(event.target)) }); if (!disposed && captured === epoch) await refresh(); } catch (error) { notice(error.message); } };
    }
    root.addEventListener('click', (event) => {
      if (disposed || suppressClick) { suppressClick = false; return; }
      const button = event.target.closest('[data-review-node],[data-review-edge],button'); if (!button) return;
      if (button.dataset.reviewPanel) showPanel(button.dataset.reviewPanel);
      if (button.dataset.reviewTab) { view = button.dataset.reviewTab; offset = 0; void refresh(); }
      if (button.hasAttribute('data-review-debt-template')) options.download('reviewdebt-source-bindings.json', tracking.template);
      if (button.hasAttribute('data-review-debt-export')) options.download('reviewdebt-debt-page.json', { snapshot: tracking.snapshot, page: tracking.page });
      if (button.hasAttribute('data-review-debt-record')) void updateTracking({ record: true });
      if (button.hasAttribute('data-review-nearby')) navigate({ nearby: true });
      if (button.dataset.reviewFile) navigate({ nearby: false, focus: button.dataset.reviewFile, layer: 'files', offset });
      if (button.dataset.reviewNode) selectNode(button.dataset.reviewNode);
      if (button.dataset.reviewInspectNode) selectNode(button.dataset.reviewInspectNode);
      if (button.dataset.reviewEdge) selectEdge(button.dataset.reviewEdge);
      if (button.dataset.reviewSource) options.onSource(JSON.parse(button.dataset.reviewSource));
      if (button.hasAttribute('data-review-all')) { search = ''; navigate({ layer: 'files', component: undefined, focus: undefined, offset: 0, changedOnly: true }); }
      if (button.hasAttribute('data-review-back') || button.hasAttribute('data-review-forward')) {
        historyAt += button.hasAttribute('data-review-back') ? -1 : 1;
        historyAt = Math.min(history.length - 1, Math.max(0, historyAt));
        ({ layer, component, focus, changedOnly, offset, search, nearby } = history[historyAt]); selected = undefined; selectedEdge = undefined; camera = { zoom: 1, x: 0, y: 0 }; void refresh();
      }
      if (button.hasAttribute('data-review-prev')) { offset = Math.max(0, offset - 40); void refresh(); }
      if (button.hasAttribute('data-review-next')) { offset += 40; void refresh(); }
      if (button.hasAttribute('data-review-focus') && selected) navigate({ nearby: false, layer: 'files', component: undefined, focus: selected.id, offset: 0 });
      if (button.hasAttribute('data-review-open-file') && selected) { const side = sourceSide || (selected.after ? 'after' : 'before'), reference = selected[side]; if (reference) options.onSource({ ...reference, side, line: selected.changeLocation?.[side] || reference.line }); }
      if (button.dataset.reviewSide && selected) void readSource(selected, button.dataset.reviewSide);
      if (button.hasAttribute('data-review-ask-file') && selected?.path) options.onQuestion({ question: options.getAnalysis().repositorySnapshot ? 'Explain how this current file works. Separate source observations from assumptions and unknown consumers.' : 'Explain this file and the behavior that changed. Separate source observations from assumptions.', mode: 'selected', attachments: [{ kind: 'file', path: selected.path, side: sourceSide || (selected.after ? 'after' : 'before') }] });
      if (button.hasAttribute('data-review-ask')) options.onQuestion({ question: options.getAnalysis().repositorySnapshot ? 'Explain this repository scope, its represented components and dependencies, available evidence and unknowns. Distinguish current source from historical activity.' : 'Explain this change, its represented callers/contracts, source evidence and remaining validation.', mode: 'pr' });
      if (button.dataset.reviewDecision) decision(button.dataset.reviewDecision);
      if (button.dataset.reviewZoom) {
        if (button.dataset.reviewZoom === 'fit') {
          const zoom = Math.min(1.4, (cameraViewport.width - 30) / currentLayout.width, (cameraViewport.height - 30) / currentLayout.height);
          camera = { zoom, x: (cameraViewport.width - currentLayout.width * zoom) / 2, y: (cameraViewport.height - currentLayout.height * zoom) / 2 };
        } else if (button.dataset.reviewZoom === 'reset') camera = { ...homeCamera };
        else {
          const zoom = Math.min(3, Math.max(.35, camera.zoom + (button.dataset.reviewZoom === 'in' ? .2 : -.2))), ratio = zoom / camera.zoom;
          camera = { zoom, x: cameraViewport.width / 2 - (cameraViewport.width / 2 - camera.x) * ratio, y: cameraViewport.height / 2 - (cameraViewport.height / 2 - camera.y) * ratio };
        }
        updateCamera();
      }
      if (button.hasAttribute('data-review-export-ontology')) options.download('reviewdebt-ontology.json', { ...ontology, '@context': { '@vocab': 'urn:reviewdebt:vocab:' } });
    }, { signal: lifecycle.signal });
    root.addEventListener('keydown', (event) => {
      if (['Enter', ' '].includes(event.key) && event.target.matches('[data-review-node],[data-review-edge]')) { event.preventDefault(); event.target.dispatchEvent(new MouseEvent('click', { bubbles: true })); }
    }, { signal: lifecycle.signal });
    root.addEventListener('pointerover', (event) => { const target = event.target.closest('[data-review-node]'); if (target) highlight(target.dataset.reviewNode); }, { signal: lifecycle.signal });
    root.addEventListener('pointerout', (event) => { if (event.target.closest('[data-review-node]')) highlight(); }, { signal: lifecycle.signal });
    root.addEventListener('pointerdown', (event) => {
      const svg = event.target.closest('.review-map'); if (!svg || event.target.closest('[data-review-node],[data-review-edge]')) return;
      drag = { clientX: event.clientX, clientY: event.clientY, x: camera.x, y: camera.y, moved: false }; svg.setPointerCapture?.(event.pointerId);
    }, { signal: lifecycle.signal });
    root.addEventListener('pointermove', (event) => {
      if (!drag) return; const svg = $('.review-map'), bounds = svg.getBoundingClientRect(), scale = Number(svg.getAttribute('viewBox').split(' ')[2]) / Math.max(1, bounds.width);
      camera.x = drag.x + (event.clientX - drag.clientX) * scale; camera.y = drag.y + (event.clientY - drag.clientY) * scale;
      drag.moved ||= Math.abs(event.clientX - drag.clientX) + Math.abs(event.clientY - drag.clientY) > 4; updateCamera();
    }, { signal: lifecycle.signal });
    const finishDrag = () => { if (drag?.moved) suppressClick = true; drag = undefined; };
    root.addEventListener('pointerup', finishDrag, { signal: lifecycle.signal }); root.addEventListener('pointercancel', () => { drag = undefined; suppressClick = false; }, { signal: lifecycle.signal });
    root.addEventListener('wheel', (event) => { if (!(event.ctrlKey || event.metaKey) || !event.target.closest('.review-map-scroll')) return; event.preventDefault(); camera.zoom = Math.min(3, Math.max(.4, camera.zoom + (event.deltaY < 0 ? .1 : -.1))); updateCamera(); }, { passive: false, signal: lifecycle.signal });
    root.addEventListener('input', (event) => { if (!event.target.matches('[data-review-search]')) return; clearTimeout(searchTimer); const value = event.target.value; searchTimer = setTimeout(() => { search = value; offset = 0; void refresh(); }, 180); }, { signal: lifecycle.signal });
    async function updateTracking(data) {
      const captured = ++epoch;
      try { const result = await call('tracking', { offset, limit: 40, ...data }); if (disposed || captured !== epoch || view !== 'tracking') return; tracking = result; renderTracking(); notice(data.record ? 'Observation recorded locally.' : 'Evidence imported locally. Review the accepted/invalid input status before recording.'); }
      catch (error) { if (!disposed && captured === epoch) notice(error.message); }
    }
    root.addEventListener('change', (event) => {
      if (event.target.matches('[data-review-debt-import]')) {
        const file = event.target.files?.[0]; if (!file) return;
        if (file.size > 4000000) { notice('Evidence exceeds 4 MB.'); return; }
        const captured = epoch;
        void file.text().then(text => { if (!disposed && captured === epoch && view === 'tracking') return updateTracking({ evidence: JSON.parse(text) }); }).catch(error => notice(error.message));
      }
      if (event.target.matches('[data-review-layer]')) { search = ''; navigate({ nearby: false, layer: event.target.value, component: undefined, focus: undefined, offset: 0 }); }
      if (event.target.matches('[data-review-unchanged]')) navigate({ changedOnly: !event.target.checked, offset: 0 });
    }, { signal: lifecycle.signal });
    return {
      async open() { const captured = epoch; try { const result = await call('overview'); if (disposed || captured !== epoch) return; overview = result; renderOverview(); remember(); await refresh(); } catch (error) { notice(error.message); } },
      destroy() { disposed = true; epoch++; sourceEpoch++; lifecycle.abort(); clearTimeout(searchTimer); }
    };
  };
})();
