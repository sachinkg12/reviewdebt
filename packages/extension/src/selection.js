/* Runs only after the explicit selection context-menu action, in Chrome's isolated world. */
(() => {
  const selection = window.getSelection(), text = selection?.toString() ?? '', fallback = { url: location.href, attachment: { kind: 'text', name: 'github-selection.txt', text: text.slice(0, 64000) } };
  if (text.length > 64000) return { url: location.href, error: 'The selected text exceeds 64,000 characters. Select a smaller portion; nothing was attached.' };
  if (!text.trim() || !selection?.rangeCount) return fallback;
  const range = selection.getRangeAt(0), element = (node) => node.nodeType === 1 ? node : node.parentElement;
  const cell = (node) => element(node)?.closest('.blob-code, [data-code-cell], [data-line-number][data-side]');
  const start = cell(range.startContainer), end = cell(range.endContainer); if (!start || !end) return fallback;
  const file = start.closest('[data-path]'); if (!file || end.closest('[data-path]') !== file) return fallback;
  const path = file.getAttribute('data-path'); if (!path || path.startsWith('/') || path.split('/').includes('..')) return fallback;
  const side = (node) => { const explicit = node.getAttribute('data-side')?.toLowerCase(); if (['left', 'before', 'old'].includes(explicit) || node.classList.contains('blob-code-deletion')) return 'before'; if (['right', 'after', 'new'].includes(explicit) || node.classList.contains('blob-code-addition')) return 'after'; return node.classList.contains('blob-code-context') ? 'after' : undefined; };
  const beforeAfter = side(start); if (!beforeAfter || beforeAfter !== side(end)) return fallback;
  const line = (node) => { const explicit = node.getAttribute('data-line-number'); if (/^[1-9]\d*$/.test(explicit || '')) return Number(explicit); const candidates = [...(node.closest('tr')?.querySelectorAll('.blob-num[data-line-number]') || [])].filter((n) => /^[1-9]\d*$/.test(n.getAttribute('data-line-number') || '')); const number = beforeAfter === 'before' ? candidates[0] : candidates.at(-1); return number ? Number(number.getAttribute('data-line-number')) : undefined; };
  const startLine = line(start), endLine = line(end); if (!startLine || !endLine || endLine < startLine || endLine - startLine > 5000) return fallback;
  const code = (node) => node.querySelector('.blob-code-inner') || node;
  const first = code(start), last = code(end); if (!first.contains(range.startContainer) || !last.contains(range.endContainer)) return fallback;
  const column = (root, node, offset) => { const prefix = document.createRange(); prefix.selectNodeContents(root); prefix.setEnd(node, offset); return prefix.toString().length + 1; };
  const startColumn = column(first, range.startContainer, range.startOffset), endColumn = column(last, range.endContainer, range.endOffset);
  const cells = [...file.querySelectorAll('.blob-code, [data-code-cell], [data-line-number][data-side]')].filter((node) => side(node) === beforeAfter && line(node) >= startLine && line(node) <= endLine);
  if (cells.length !== endLine - startLine + 1 || cells[0] !== start || cells.at(-1) !== end || cells.some((node, index) => line(node) !== startLine + index)) return fallback;
  // Reconstruct only the selected code cells. DOM Range text can include line-number UI.
  const selectedText = cells.map((node, index) => { let value = code(node).textContent; if (index === cells.length - 1) value = value.slice(0, endColumn - 1); if (index === 0) value = value.slice(startColumn - 1); return value; }).join('\n');
  // Text is verified against the pinned file by the companion. Unknown layouts stay supplied text.
  return { url: location.href, attachment: { kind: 'selection', path, side: beforeAfter, startLine, endLine, startColumn, endColumn, expectedText: selectedText } };
})();
