#!/usr/bin/env node
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const distSchema = resolve(repoRoot, 'packages/core/dist/schema/report-schema.js');

const mod = await import(distSchema);
const out = resolve(repoRoot, 'schemas/reviewdebt-report.schema.json');
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(mod.REPORT_SCHEMA, null, 2) + '\n');
console.log(`Emitted ${out}`);
