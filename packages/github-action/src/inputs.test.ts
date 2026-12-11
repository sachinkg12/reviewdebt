import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { readInputs } from './inputs.js';

function setInput(name: string, value: string | undefined): void {
  // @actions/core.getInput reads from `INPUT_<NAME>` where <NAME> is
  // name.replace(/ /g, '_').toUpperCase(). Hyphens are preserved.
  const key = `INPUT_${name.replace(/ /g, '_').toUpperCase()}`;
  if (value === undefined) {
    delete process.env[key];
  } else {
    process.env[key] = value;
  }
}

function clearAllInputs(): void {
  for (const k of Object.keys(process.env)) {
    if (k.startsWith('INPUT_')) delete process.env[k];
  }
}

beforeEach(() => {
  clearAllInputs();
  setInput('github-token', 'tok');
});

afterEach(() => {
  clearAllInputs();
});

describe('readInputs', () => {
  it('returns the github-token verbatim', () => {
    setInput('github-token', 'ghs_abc');
    expect(readInputs().githubToken).toBe('ghs_abc');
  });

  it('throws when github-token is missing', () => {
    setInput('github-token', undefined);
    expect(() => readInputs()).toThrow();
  });

  it('returns null for absent base-ref and head-ref', () => {
    const r = readInputs();
    expect(r.baseRef).toBeNull();
    expect(r.headRef).toBeNull();
  });

  it('returns the trimmed value for present base-ref and head-ref', () => {
    setInput('base-ref', '  main  ');
    setInput('head-ref', '  feature/x  ');
    const r = readInputs();
    expect(r.baseRef).toBe('main');
    expect(r.headRef).toBe('feature/x');
  });

  it('returns null for empty fail-on-score-above (advisory mode)', () => {
    expect(readInputs().failOnScoreAbove).toBeNull();
  });

  it('parses a numeric fail-on-score-above in range', () => {
    setInput('fail-on-score-above', '75');
    expect(readInputs().failOnScoreAbove).toBe(75);
  });

  it('throws on fail-on-score-above out of range', () => {
    setInput('fail-on-score-above', '150');
    expect(() => readInputs()).toThrow(/0\.\.100/);
  });

  it('throws on fail-on-score-above that is not a finite number', () => {
    setInput('fail-on-score-above', 'maybe');
    expect(() => readInputs()).toThrow(/0\.\.100/);
  });

  it('defaults comment to true', () => {
    expect(readInputs().comment).toBe(true);
  });

  it('parses comment=false (case-insensitive variants)', () => {
    for (const v of ['false', 'False', '0', 'no', 'off']) {
      setInput('comment', v);
      expect(readInputs().comment, `for value ${v}`).toBe(false);
    }
  });

  it('parses comment=true (case-insensitive variants)', () => {
    for (const v of ['true', 'TRUE', '1', 'yes', 'on']) {
      setInput('comment', v);
      expect(readInputs().comment, `for value ${v}`).toBe(true);
    }
  });

  it('defaults comment-mode to upsert and rejects invalid modes', () => {
    expect(readInputs().commentMode).toBe('upsert');
    setInput('comment-mode', 'maybe');
    expect(() => readInputs()).toThrow(/comment-mode/);
  });

  it('returns the documented defaults for config-path, output-json, output-markdown', () => {
    const r = readInputs();
    expect(r.configPath).toBe('.reviewdebt.yml');
    expect(r.outputJson).toBe('reviewdebt.json');
    expect(r.outputMarkdown).toBe('reviewdebt.md');
  });
  it('enables graph output by default and supports opting out', () => {
    expect(readInputs()).toMatchObject({ visual: true, repositoryPath: '.', outputVisualJson: 'reviewdebt-analysis.json', outputVisualHtml: 'reviewdebt-visual.html' });
    setInput('visual', 'false'); expect(readInputs().visual).toBe(false);
  });
  it('leaves model review off until explicitly configured and bounds all model calls', () => {
    expect(readInputs()).toMatchObject({ llmProvider: 'off', llmModel: '', llmApiKey: '', llmMaxRequests: 12, llmInputBytes: 32000 });
    setInput('llm-provider', 'anthropic'); setInput('llm-model', 'owner-selected-model');
    expect(readInputs()).toMatchObject({ llmProvider: 'anthropic', llmModel: 'owner-selected-model' });
    setInput('llm-max-requests', '1'); expect(() => readInputs()).toThrow('llm-max-requests');
    setInput('llm-max-requests', '12'); setInput('llm-input-bytes', '100'); expect(() => readInputs()).toThrow('llm-input-bytes');
  });
  it('rejects unimplemented provider names', () => {
    setInput('llm-provider', 'copilot'); expect(() => readInputs()).toThrow('llm-provider');
  });
});
