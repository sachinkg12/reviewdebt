import { describe, it, expect } from 'vitest';
import { defaultTokenCounters, TokenCounters } from '../adapters/providers/tokenizers.js';
import { commandProvider } from '../adapters/providers/command.js';
import { analysis } from './helpers.js';
import { ModelBudget } from '../domain/budget.js';
describe('exact text counters and trusted command transport', () => {
  it('counts explicit encodings including literal special-token text and enforces the chosen token bound', () => {
    const counter = defaultTokenCounters.create('cl100k_base');
    expect(counter.exact).toBe(true); expect(counter.count('hello world')).toBe(2);
    expect(counter.count('<|endoftext|>')).toBeGreaterThan(1);
    const budget = new ModelBudget({ maxRequests: 2, inputBytes: 32000, maxOutputTokens: 100, maxInputTokens: 1, tokenCounter: counter });
    expect(budget.reserve('hello world')).toBe(false);
    expect(() => new TokenCounters().create('missing')).toThrow('Unknown');
  });
  it('passes a bounded request as JSON stdin and validates structured stdout without a shell', async () => {
    const script = `let text=''; process.stdin.on('data',c=>text+=c); process.stdin.on('end',()=>{const input=JSON.parse(text); process.stdout.write(JSON.stringify({summary:'Scripted command fixture',changes:[{statement:'Fixture changed',evidenceIds:[input.unit.evidenceIds[0]]}],questions:[],unknowns:[]}));});`;
    const provider = commandProvider.create({ id: 'command', model: 'fixture', command: { executable: process.execPath, args: ['-e', script] } });
    const a = analysis({ 'src/a.ts': 'export const a=0;' }, { 'src/a.ts': 'export const a=1;' });
    expect((await provider.explain(a.plan.units[0]!)).summary).toBe('Scripted command fixture');
    const controller = new AbortController(); controller.abort();
    await expect(provider.explain(a.plan.units[0]!, { signal: controller.signal })).rejects.toThrow('cancelled');
    expect(commandProvider.status({ id: 'command', model: '', command: { executable: './proposed-code', args: [] } }).ready).toBe(false);
  });
});
