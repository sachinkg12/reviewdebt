import { parse as parseYaml } from 'yaml';
import type { ReviewDebtConfig } from '../types/config.js';
import type { ConfigWarning } from '../types/report.js';
import { mergeConfig } from './merge.js';
import { BUILTIN_CHECK_IDS, BUILTIN_TOP_LEVEL_KEYS } from './builtin-ids.js';

export interface ParseResult {
  config: ReviewDebtConfig;
  warnings: ConfigWarning[];
}

export class ConfigError extends Error {
  public readonly path?: string;

  constructor(message: string, path?: string) {
    super(message);
    this.name = 'ConfigError';
    if (path !== undefined) this.path = path;
  }
}

export function parseConfig(rawYaml: string | undefined): ParseResult {
  if (!rawYaml || rawYaml.trim() === '') {
    return { config: mergeConfig(undefined), warnings: [] };
  }

  let raw: unknown;
  try {
    raw = parseYaml(rawYaml);
  } catch (err) {
    throw new ConfigError(`Invalid YAML: ${(err as Error).message}`);
  }
  if (raw === null || raw === undefined) {
    return { config: mergeConfig(undefined), warnings: [] };
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ConfigError('Config root must be a YAML mapping');
  }

  const obj = raw as Record<string, unknown>;
  const warnings: ConfigWarning[] = [];

  for (const key of Object.keys(obj)) {
    if (!(BUILTIN_TOP_LEVEL_KEYS as readonly string[]).includes(key)) {
      warnings.push({ kind: 'unknown-key', message: `Unknown config key: ${key}`, path: key });
    }
  }

  const checksRaw = obj.checks;
  if (checksRaw !== undefined) {
    if (typeof checksRaw !== 'object' || checksRaw === null || Array.isArray(checksRaw)) {
      throw new ConfigError('`checks` must be a mapping', 'checks');
    }
    for (const [id, val] of Object.entries(checksRaw as Record<string, unknown>)) {
      if (!(BUILTIN_CHECK_IDS as readonly string[]).includes(id)) {
        warnings.push({ kind: 'unknown-check-id', message: `Unknown check id: ${id}`, path: `checks.${id}` });
      }
      if (val !== null && typeof val === 'object') {
        const valObj = val as Record<string, unknown>;
        if ('enabled' in valObj && typeof valObj.enabled !== 'boolean') {
          throw new ConfigError(`Invalid enabled for check '${id}': must be a boolean`, `checks.${id}.enabled`);
        }
        const cap = valObj.scoreCap;
        if (cap !== undefined) {
          if (typeof cap !== 'number' || !Number.isFinite(cap) || cap < 0) {
            throw new ConfigError(`Invalid scoreCap for check '${id}': must be a non-negative number`, `checks.${id}.scoreCap`);
          }
        }
      }
    }
  }

  const failOn = obj.failOnScoreAbove;
  if (failOn !== undefined && failOn !== null) {
    if (typeof failOn !== 'number' || !Number.isFinite(failOn) || failOn < 0 || failOn > 100) {
      throw new ConfigError('failOnScoreAbove must be a number between 0 and 100', 'failOnScoreAbove');
    }
  }

  const commentMode = obj.commentMode;
  if (commentMode !== undefined && !['upsert', 'append', 'off'].includes(commentMode as string)) {
    throw new ConfigError(`commentMode must be one of: upsert, append, off`, 'commentMode');
  }

  // thresholds must be a mapping of finite numbers — otherwise garbage propagates
  // into computeReviewMinutes and yields NaN in the report.
  const thresholdsRaw = obj.thresholds;
  if (thresholdsRaw !== undefined && thresholdsRaw !== null) {
    if (typeof thresholdsRaw !== 'object' || Array.isArray(thresholdsRaw)) {
      throw new ConfigError('`thresholds` must be a mapping', 'thresholds');
    }
    for (const [k, v] of Object.entries(thresholdsRaw as Record<string, unknown>)) {
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        throw new ConfigError(`threshold '${k}' must be a finite number`, `thresholds.${k}`);
      }
    }
  }

  // List fields must be lists of strings — a bare scalar would otherwise be
  // spread into individual characters by mergeConfig.
  const stringListFields = [
    'riskPaths',
    'testPathPatterns',
    'generatedFilePatterns',
    'customClaimPatterns',
    'ignorePaths',
  ] as const;
  for (const field of stringListFields) {
    const val = obj[field];
    if (val === undefined || val === null) continue;
    if (!Array.isArray(val)) {
      throw new ConfigError(`\`${field}\` must be a list`, field);
    }
    if (val.some((x) => typeof x !== 'string')) {
      throw new ConfigError(`\`${field}\` must be a list of strings`, field);
    }
  }

  const merged = mergeConfig(obj as Partial<ReviewDebtConfig>);
  return { config: merged, warnings };
}
