import type { Report } from '@reviewdebt/core';

function sortKeys<T>(value: T): T {
  if (Array.isArray(value)) return value.map(sortKeys) as unknown as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = sortKeys((value as Record<string, unknown>)[key]);
    }
    return out as unknown as T;
  }
  return value;
}

export interface RenderJsonOptions {
  pretty?: boolean;
}

export function renderJson(report: Report, options: RenderJsonOptions = {}): string {
  const canonical = sortKeys(report);
  return options.pretty
    ? JSON.stringify(canonical, null, 2) + '\n'
    : JSON.stringify(canonical);
}

export function renderJsonObject(report: Report): Report {
  return sortKeys(report);
}
