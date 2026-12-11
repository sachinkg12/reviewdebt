#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const distSchema = resolve(repoRoot, 'packages/core/dist/schema/report-schema.js');
const committed = resolve(repoRoot, 'schemas/reviewdebt-report.schema.json');

const mod = await import(distSchema);
const expected = JSON.stringify(mod.REPORT_SCHEMA, null, 2) + '\n';
const actual = readFileSync(committed, 'utf8');

if (expected !== actual) {
  console.error('schema:check FAILED. Committed schema is out of sync.');
  console.error('Run `npm run schema:emit` and commit the result.');
  process.exit(1);
}
console.log('schema:check OK');
