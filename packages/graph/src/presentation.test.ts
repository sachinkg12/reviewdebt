import { describe, expect, it } from 'vitest';
import { analyzeGraph, componentOverview, renderComponentMermaid, renderComponentSvg, renderGraphMarkdown } from './index.js';

describe('GitHub presentation', () => {
  const before = { ref: 'base', files: [{ path: 'src/api/a.ts', content: 'export const a=1;' }, { path: 'src/client/b.ts', content: "import { a } from '../api/a'; export const b=a;" }] };
  const after = { ref: 'head', files: [{ path: 'src/api/a.ts', content: 'export const a=2;' }, before.files[1]!] };
  const graph = analyzeGraph(before, after);
  it('uses the same component graph for SVG and native GitHub Mermaid', () => {
    expect(componentOverview(graph).nodes).toHaveLength(2);
    expect(renderComponentMermaid(graph)).toContain('src/client');
    expect(renderComponentSvg(graph)).toContain('Component import graph');
    expect(renderGraphMarkdown(graph, { repositoryUrl: 'https://github.com/o/r' })).toContain('https://github.com/o/r/blob/head/src/api/a.ts#L1');
  });
  it('bounds the overview and escapes strings that could close a diagram fence or inject markup', () => {
    const malicious = { ...graph, nodes: graph.nodes.map((n) => n.kind === 'component' ? { ...n, label: 'x```\n<script>alert(1)</script>"' } : n) };
    expect(renderComponentMermaid(malicious)).not.toContain('```');
    expect(renderComponentSvg(malicious)).not.toContain('<script>');
    expect(renderGraphMarkdown(graph)).toContain('model review has not run');
    expect(componentOverview(graph, 1).nodes).toHaveLength(1);
  });
  it('exposes keyboard-operable components and connections without churn as the node summary', () => {
    const svg = renderComponentSvg(graph, 12, true);
    expect(svg).toContain('role="button" tabindex="0"');
    expect(svg).toContain('data-component="src/api"');
    expect(svg).toContain('data-source-component="src/client"');
    expect(svg).not.toContain('/ −');
    expect(svg).not.toContain('onclick=');
  });
});
