import { describe, it, expect } from 'vitest';
import { parseConfig, ConfigError } from './parse.js';

describe('parseConfig', () => {
  it('returns defaults for empty input', () => {
    const r = parseConfig('');
    expect(r.warnings).toEqual([]);
    expect(r.config.advisoryOnly).toBe(true);
    expect(r.config.commentMode).toBe('upsert');
    expect(r.config.checks['diff-size']?.enabled).toBe(true);
  });

  it('rejects a non-numeric threshold instead of producing NaN minutes (bug #1)', () => {
    expect(() => parseConfig('thresholds:\n  minutesPerLine: hello\n')).toThrow(ConfigError);
  });

  it('rejects a bare scalar where a string list is expected (bug #7)', () => {
    expect(() => parseConfig('customClaimPatterns: tests pass\n')).toThrow(ConfigError);
  });

  it('de-duplicates a user pattern that repeats a default (bug #5)', () => {
    const cfg = parseConfig('customClaimPatterns:\n  - "safe change"\n').config;
    expect(cfg.customClaimPatterns.filter((p) => p === 'safe change').length).toBe(1);
  });

  it('warns on unknown top-level keys', () => {
    const r = parseConfig('made_up_key: 1\nthresholds: {}');
    expect(r.warnings).toEqual([
      { kind: 'unknown-key', message: 'Unknown config key: made_up_key', path: 'made_up_key' },
    ]);
  });

  it('warns on unknown check ids', () => {
    const r = parseConfig('checks:\n  nope:\n    enabled: false');
    expect(r.warnings).toEqual([
      { kind: 'unknown-check-id', message: "Unknown check id: nope", path: 'checks.nope' },
    ]);
  });

  it('honors per-check enabled override', () => {
    const r = parseConfig('checks:\n  ai-indicators:\n    enabled: false');
    expect(r.config.checks['ai-indicators']?.enabled).toBe(false);
  });

  it('honors per-check scoreCap', () => {
    const r = parseConfig('checks:\n  risk-paths:\n    scoreCap: 10');
    expect(r.config.checks['risk-paths']?.scoreCap).toBe(10);
  });

  it('throws on negative scoreCap', () => {
    expect(() => parseConfig('checks:\n  risk-paths:\n    scoreCap: -1')).toThrow(ConfigError);
  });

  it('throws on non-numeric scoreCap', () => {
    expect(() => parseConfig('checks:\n  risk-paths:\n    scoreCap: foo')).toThrow(ConfigError);
  });

  it('throws on non-boolean enabled', () => {
    expect(() => parseConfig('checks:\n  ai-indicators:\n    enabled: maybe')).toThrow(ConfigError);
  });

  it('throws on invalid commentMode', () => {
    expect(() => parseConfig('commentMode: maybe')).toThrow(ConfigError);
  });

  it('throws on invalid YAML', () => {
    expect(() => parseConfig('::: invalid yaml :::')).toThrow(ConfigError);
  });

  it('merges custom riskPaths additively', () => {
    const r = parseConfig('riskPaths:\n  - my-secret-dir');
    expect(r.config.riskPaths).toContain('auth');
    expect(r.config.riskPaths).toContain('my-secret-dir');
  });
});
