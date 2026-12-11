import { describe, it, expect } from 'vitest';
import { createProgram } from './program.js';

describe('createProgram', () => {
  it('sets the program name to "reviewdebt"', () => {
    expect(createProgram().name()).toBe('reviewdebt');
  });

  it('exposes a description that names the product', () => {
    const desc = createProgram().description();
    expect(desc.toLowerCase()).toContain('reviewdebt');
  });

  it('reports a 0.1.0 version', () => {
    expect(createProgram().version()).toBe('0.1.0');
  });

  it('registers the init, validate-config, explain, and scan commands', () => {
    const p = createProgram();
    const names = p.commands.map((c) => c.name());
    expect(names).toContain('init');
    expect(names).toContain('validate-config');
    expect(names).toContain('explain');
    expect(names).toContain('scan');
  });
});
