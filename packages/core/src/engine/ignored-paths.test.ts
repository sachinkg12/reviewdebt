import { describe, it, expect } from 'vitest';
import { globToRegex, normalizeIgnoredPaths } from './ignored-paths.js';
import type { PullRequestContext } from '../types/context.js';

describe('globToRegex', () => {
  it('**/foo matches root and nested', () => {
    const re = globToRegex('**/foo');
    expect(re.test('foo')).toBe(true);
    expect(re.test('a/foo')).toBe(true);
    expect(re.test('a/b/foo')).toBe(true);
    expect(re.test('bar')).toBe(false);
    expect(re.test('foo/bar')).toBe(false);
  });

  it('foo/** matches dir and its contents', () => {
    const re = globToRegex('foo/**');
    expect(re.test('foo')).toBe(true);
    expect(re.test('foo/a')).toBe(true);
    expect(re.test('foo/a/b')).toBe(true);
    expect(re.test('bar')).toBe(false);
    expect(re.test('food')).toBe(false);
  });

  it('dist/** matches dist contents', () => {
    const re = globToRegex('dist/**');
    expect(re.test('dist')).toBe(true);
    expect(re.test('dist/a.js')).toBe(true);
    expect(re.test('dist/sub/b.js')).toBe(true);
    expect(re.test('not-dist/a.js')).toBe(false);
  });

  it('src/**/*.test.ts matches test files at any depth under src/', () => {
    const re = globToRegex('src/**/*.test.ts');
    expect(re.test('src/a.test.ts')).toBe(true);
    expect(re.test('src/a/b.test.ts')).toBe(true);
    expect(re.test('src/a/b/c.test.ts')).toBe(true);
    expect(re.test('src/foo.ts')).toBe(false);
    expect(re.test('lib/a.test.ts')).toBe(false);
  });

  it('*.log matches only root-level log files', () => {
    const re = globToRegex('*.log');
    expect(re.test('a.log')).toBe(true);
    expect(re.test('debug.log')).toBe(true);
    expect(re.test('dir/a.log')).toBe(false);
    expect(re.test('a.txt')).toBe(false);
  });

  it('**/*.generated.ts matches generated files at any depth', () => {
    const re = globToRegex('**/*.generated.ts');
    expect(re.test('a.generated.ts')).toBe(true);
    expect(re.test('src/a.generated.ts')).toBe(true);
    expect(re.test('src/a/b.generated.ts')).toBe(true);
    expect(re.test('a.ts')).toBe(false);
  });

  it('config/*.yml matches yml files only directly in config/', () => {
    const re = globToRegex('config/*.yml');
    expect(re.test('config/a.yml')).toBe(true);
    expect(re.test('config/sub/a.yml')).toBe(false);
    expect(re.test('not-config/a.yml')).toBe(false);
    expect(re.test('config/a.yaml')).toBe(false);
  });
});

describe('normalizeIgnoredPaths', () => {
  function baseCtx(): Omit<PullRequestContext, 'ignoredPathCount'> {
    return {
      baseRef: 'main',
      headRef: 'HEAD',
      changedFiles: [
        { path: 'src/a.ts', status: 'modified', addedLines: 1, deletedLines: 0, isBinary: false, isGenerated: false },
        { path: 'dist/b.js', status: 'added', addedLines: 1, deletedLines: 0, isBinary: false, isGenerated: false },
        { path: 'README.md', status: 'modified', addedLines: 1, deletedLines: 0, isBinary: false, isGenerated: false },
      ],
      fileDiffs: [
        { path: 'src/a.ts', patch: '', isBinary: false },
        { path: 'dist/b.js', patch: '', isBinary: false },
        { path: 'README.md', patch: '', isBinary: false },
      ],
      commits: [],
      prTitle: '',
      prBody: '',
      prLabels: [],
      prBranchName: '',
      linkedIssues: [],
      ciChecks: [],
      ciOverallStatus: 'unavailable',
      repositoryMetadata: {},
    };
  }

  it('returns count 0 and unchanged context when ignorePaths is empty', () => {
    const r = normalizeIgnoredPaths(baseCtx(), []);
    expect(r.ignoredPathCount).toBe(0);
    expect(r.changedFiles.length).toBe(3);
    expect(r.fileDiffs.length).toBe(3);
  });

  it('removes ignored paths from both changedFiles and fileDiffs', () => {
    const r = normalizeIgnoredPaths(baseCtx(), ['dist/**']);
    expect(r.ignoredPathCount).toBe(1);
    expect(r.changedFiles.map((f) => f.path)).toEqual(['src/a.ts', 'README.md']);
    expect(r.fileDiffs.map((d) => d.path)).toEqual(['src/a.ts', 'README.md']);
  });
});
