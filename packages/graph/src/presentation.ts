import type { ChangeGraph, Edge, Entity } from './types.js';

export interface ComponentOverview {
  nodes: Entity[];
  edges: { source: string; target: string; change: Edge['change']; count: number }[];
  totalComponents: number;
}
export function componentOverview(graph: ChangeGraph, limit = 12): ComponentOverview {
  const nodes = graph.nodes.filter((n) => n.kind === 'component').sort((a, b) =>
    Number(b.change !== 'unchanged') - Number(a.change !== 'unchanged') ||
    Number(b.potentiallyAffected) - Number(a.potentiallyAffected) || a.label.localeCompare(b.label)).slice(0, limit);
  const included = new Set(nodes.map((n) => n.component));
  const entities = new Map(graph.nodes.map((n) => [n.id, n]));
  const grouped = new Map<string, ComponentOverview['edges'][number]>();
  for (const e of graph.edges) {
    if (e.relation !== 'imports') continue;
    const source = entities.get(e.source)?.component, target = entities.get(e.target)?.component;
    if (!source || !target || source === target || !included.has(source) || !included.has(target)) continue;
    const key = JSON.stringify([source, target, e.change]);
    const existing = grouped.get(key);
    if (existing) existing.count++;
    else grouped.set(key, { source, target, change: e.change, count: 1 });
  }
  return { nodes, edges: [...grouped.values()], totalComponents: graph.nodes.filter((n) => n.kind === 'component').length };
}
const html = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const md = (s: string) => s.replace(/[\r\n]/g, ' ').replace(/([\\`*_[\]<>|])/g, '\\$1').replaceAll('@', '@\u200b');
const mermaid = (s: string) => s.replace(/[\r\n]/g, ' ').replaceAll('&', '&amp;').replaceAll('"', '#quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('`', '′');

export function renderComponentMermaid(graph: ChangeGraph, limit = 12): string {
  const overview = componentOverview(graph, limit);
  const ids = new Map(overview.nodes.map((n, i) => [n.component, `c${i}`]));
  const lines = ['flowchart LR'];
  for (const n of overview.nodes) lines.push(`  ${ids.get(n.component)}["${mermaid(n.label)}${n.change !== 'unchanged' ? ' · changed' : n.potentiallyAffected ? ' · possible dependent' : ' · context'}"]`);
  for (const e of overview.edges.slice(0, 24)) lines.push(`  ${ids.get(e.source)} ${e.change === 'removed' ? '-. "removed import" .->' : e.change === 'added' ? '-- "new import" -->' : '-- "imports" -->'} ${ids.get(e.target)}`);
  return lines.join('\n');
}
export function componentSummary(graph: ChangeGraph, component: string): string {
  const r = graph.review;
  const failures = r?.callChecks.filter((c) => c.status === 'too-few') ?? [];
  const outgoing = failures.filter((f) => r?.calls.find((c) => c.id === f.callId)?.component === component).length;
  const incoming = failures.filter((f) => r?.functions.find((c) => c.id === f.targetId)?.component === component).length;
  if (outgoing) return `${outgoing} call${outgoing === 1 ? '' : 's'} need${outgoing === 1 ? 's' : ''} an update`;
  if (incoming) return `${incoming} caller${incoming === 1 ? '' : 's'} need${incoming === 1 ? 's' : ''} an update`;
  const interfaces = r?.functions.filter((f) => f.component === component && f.signatureChanged).length ?? 0;
  if (interfaces) return `${interfaces} interface${interfaces === 1 ? '' : 's'} changed`;
  const tests = new Set(graph.nodes.filter((n) => n.kind === 'test').map((n) => n.path));
  const conditions = r?.observations.filter((o) => o.component === component && o.kind === 'condition-added' && !tests.has(o.evidence.path)).length ?? 0;
  if (conditions) return `${conditions} condition${conditions === 1 ? '' : 's'} changed`;
  const functions = r?.functions.filter((f) => f.component === component).length ?? 0;
  if (functions) return `${functions} function${functions === 1 ? '' : 's'} changed`;
  const callers = new Set(r?.calls.filter((c) => c.targetComponent === component).map((c) => c.component));
  if (callers.size) return `Called by ${callers.size} indexed component${callers.size === 1 ? '' : 's'}`;
  const files = graph.nodes.filter((n) => n.component === component && ['file', 'test'].includes(n.kind));
  return `${files.length} file${files.length === 1 ? '' : 's'} in scope`;
}
export function renderComponentSvg(graph: ChangeGraph, limit = 12, interactive = false): string {
  const overview = componentOverview(graph, limit), columns = 3;
  const width = 710, height = Math.max(195, Math.ceil(overview.nodes.length / columns) * 130 + 70);
  const positions = new Map(overview.nodes.map((n, i) => [n.component, { x: 18 + (i % columns) * 235, y: 50 + Math.floor(i / columns) * 130 }]));
  const edges = overview.edges.map((e) => {
    const a = positions.get(e.source)!, b = positions.get(e.target)!, same = a.y === b.y, down = b.y > a.y;
    const x1 = same ? a.x + (b.x > a.x ? 210 : 0) : a.x + 105, x2 = same ? b.x + (b.x > a.x ? 0 : 210) : b.x + 105;
    const y1 = same ? a.y + 38 : a.y + (down ? 76 : 0), y2 = same ? b.y + 38 : b.y + (down ? 0 : 76);
    const longRow = same && Math.abs(a.x - b.x) > 235;
    const path = longRow ? `M${a.x + 105} ${a.y} C${a.x + 105} ${a.y - 50},${b.x + 105} ${b.y - 50},${b.x + 105} ${b.y}` : same ? `M${x1} ${y1} C${(x1 + x2) / 2} ${y1},${(x1 + x2) / 2} ${y2},${x2} ${y2}` : `M${x1} ${y1} C${x1} ${(y1 + y2) / 2},${x2} ${(y1 + y2) / 2},${x2} ${y2}`;
    const middleX = longRow ? (a.x + b.x) / 2 + 105 : (x1 + x2) / 2;
    const middleY = longRow ? a.y - 37.5 : (y1 + y2) / 2;
    const label = `${e.source} imports ${e.target} (${e.change})`;
    return `<g${interactive ? ` class="map-connection" role="button" tabindex="0" aria-label="Inspect ${html(label)}" data-source-component="${html(e.source)}" data-target-component="${html(e.target)}" data-change="${e.change}"` : ''}><path d="${path}" fill="none" stroke="${e.change === 'added' ? '#168967' : '#9daebd'}" stroke-width="${e.change === 'added' ? 2 : 1.4}" ${e.change === 'removed' ? 'stroke-dasharray="5 4"' : ''} marker-end="url(#rd-arrow)"/>${interactive ? `<path d="${path}" fill="none" stroke="transparent" stroke-width="16"/><circle cx="${middleX}" cy="${middleY}" r="10" fill="#fff" stroke="${e.change === 'added' ? '#168967' : '#9daebd'}"/><text x="${middleX}" y="${middleY + 3.5}" text-anchor="middle" fill="#37697c" font-size="10" aria-hidden="true">↗</text>` : ''}<title>${html(label)}</title></g>`;
  }).join('');
  const nodes = overview.nodes.map((n) => {
    const p = positions.get(n.component)!, changed = n.change !== 'unchanged';
    const label = n.label.length > 24 ? '…' + n.label.slice(-23) : n.label;
    const summary = componentSummary(graph, n.component), issue = summary.includes('needs an update') || summary.includes('need an update');
    return `<g transform="translate(${p.x},${p.y})"${interactive ? ` class="map-component" role="button" tabindex="0" aria-label="Inspect ${html(n.label)}: ${html(summary)}" data-component="${html(n.component)}"` : ''}><rect width="210" height="76" rx="7" fill="${issue ? '#fff1ed' : changed ? '#fffaf0' : '#f7f9fc'}" stroke="${issue ? '#c5634e' : changed ? '#d6b36a' : '#cdd8e3'}"${!changed && n.potentiallyAffected ? ' stroke-dasharray="4 3"' : ''}/><text x="13" y="20" font-size="9" fill="#687989">${issue ? 'CHECK CALLER' : changed ? 'CHANGED' : 'CONTEXT'}</text><text x="13" y="42" font-size="12" font-weight="600" fill="#263c4b">${html(label)}</text><text x="13" y="61" font-size="10" fill="${issue ? '#a43e2c' : '#526979'}">${html(summary)}</text><title>${html(n.label + ': ' + summary)}</title></g>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" role="${interactive ? 'group' : 'img'}" aria-label="Component import graph" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif"><defs><marker id="rd-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0 L10 5 L0 10z" fill="#91a6b5"/></marker></defs>${edges}${nodes}</svg>`;
}
export interface GraphMarkdownOptions { repositoryUrl?: string; runUrl?: string; plannedRequests?: number; omittedPaths?: number; modelReview?: 'complete' | 'partial' | 'unavailable' }
export function renderGraphMarkdown(graph: ChangeGraph, options: GraphMarkdownOptions = {}): string {
  const m = graph.metrics, overview = componentOverview(graph);
  const lines = ['### Change map', '', `${m.changedFiles} changed files · ${m.changedComponents} changed components · ${m.changedSymbols} changed declarations · ${m.potentiallyAffectedFiles} possible dependent files`, ''];
  const citation = (e: { path: string; line: number; ref: string }) => {
    const label = md(`${e.path}:${e.line}`);
    return options.repositoryUrl ? `[${label}](${options.repositoryUrl}/blob/${encodeURIComponent(e.ref)}/${e.path.split('/').map(encodeURIComponent).join('/')}#L${e.line})` : label;
  };
  if (graph.review) {
    const failures = graph.review.callChecks.filter((c) => c.status === 'too-few');
    lines.push('**Caller compatibility**', '');
    if (failures.length) for (const f of failures.slice(0, 8)) lines.push(`- ${md(f.statement)} Inspect ${f.evidence.slice(0, 2).map(citation).join(' and ')}.`);
    else lines.push('No missing arguments found by the limited changed-interface check. Types, runtime behavior, and unindexed callers remain unchecked.');
    const matching = graph.review.callChecks.filter((c) => c.status === 'count-matches');
    for (const c of matching.slice(0, 4)) lines.push(`- ${md(c.statement)} ${citation(c.evidence[0]!)}. Types and behavior remain unchecked.`);
    lines.push('', '**Changed functions and methods**', '');
    for (const f of graph.review.functions.slice(0, 10)) {
      lines.push(`- ${md(f.name)}: ${f.signatureChanged ? `${md(f.before?.signature ?? '(new function)')} → ${md(f.after?.signature ?? '(removed)')}` : 'body changed; parameter signature unchanged'}. ${citation((f.after ?? f.before)!.evidence)}.`);
    }
    if (!graph.review.functions.length) lines.push('No function or method changes were resolved in the indexed JavaScript/TypeScript files.');
    lines.push('', 'These are source checks, not a full project typecheck or runtime validation.', '');
  }
  if (overview.nodes.length) lines.push('```mermaid', renderComponentMermaid(graph), '```', '');
  lines.push('Arrows show static imports, not verified runtime calls. Component boundaries are inferred from paths unless configured.', '');
  if (overview.nodes.length < overview.totalComponents) lines.push(`Showing ${overview.nodes.length} of ${overview.totalComponents} components. The detailed report contains the complete indexed graph.`, '');
  lines.push('<details>', '<summary>Changed files and source evidence</summary>', '', '| File | Change | Lines |', '| --- | --- | --- |');
  const changed = graph.nodes.filter((n) => ['file', 'test'].includes(n.kind) && n.change !== 'unchanged');
  for (const n of changed.slice(0, 20)) {
    const ref = n.after?.ref ?? n.before?.ref, path = n.path!;
    const url = options.repositoryUrl && ref ? `${options.repositoryUrl}/blob/${encodeURIComponent(ref)}/${path.split('/').map(encodeURIComponent).join('/')}#L${n.after?.line ?? n.before?.line ?? 1}` : '';
    const label = url ? `[${md(path)}](${url})` : md(path);
    lines.push(`| ${label} | ${n.change} | +${n.addedLines} / −${n.deletedLines} |`);
  }
  if (changed.length > 20) lines.push('', `${changed.length - 20} more changed paths are in the detailed report.`);
  lines.push('', '</details>', '', options.modelReview ? `**Review coverage:** source extraction completed; model processing is ${options.modelReview}. See the LLM explanation for accepted results and incomplete work.` : '**Review coverage:** structural analysis only; model review has not run.');
  if (options.plannedRequests !== undefined) lines.push(`${options.plannedRequests} bounded model requests are planned; ${options.omittedPaths ?? 0} changed paths have no reviewable patch.`);
  lines.push('External consumers, production traffic, and absence of defects are not established.');
  lines.push('The score and review-minute estimate are heuristics, not validated predictions.');
  if (options.runUrl) lines.push('', `[Workflow summary and downloadable interactive report](${options.runUrl})`);
  return lines.join('\n') + '\n';
}
