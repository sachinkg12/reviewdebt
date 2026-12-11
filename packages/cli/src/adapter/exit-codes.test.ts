import { describe, it, expect } from 'vitest';
import { EXIT_OK, EXIT_FAILURE, EXIT_RUNTIME_ERROR } from './exit-codes.js';

describe('exit codes', () => {
  it('are distinct non-negative integers with EXIT_OK = 0 and EXIT_FAILURE = 1', () => {
    const codes = [EXIT_OK, EXIT_FAILURE, EXIT_RUNTIME_ERROR];
    expect(EXIT_OK).toBe(0);
    expect(EXIT_FAILURE).toBe(1);
    expect(new Set(codes).size).toBe(codes.length);
    for (const c of codes) {
      expect(Number.isInteger(c)).toBe(true);
      expect(c).toBeGreaterThanOrEqual(0);
    }
  });
});
