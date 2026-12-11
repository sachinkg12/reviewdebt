import { defineConfig } from 'tsup';
import { readFile, writeFile } from 'node:fs/promises';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['cjs'],
  target: 'node20',
  clean: true,
  bundle: true,
  // Force .js extension so action.yml's `main: dist/index.js` resolves correctly.
  // Without this, tsup emits .cjs when package.json has "type": "module".
  outExtension: () => ({ js: '.js' }),
  // Inline ALL dependencies — GitHub Action runtimes don't `npm install` per
  // consumer run, so the bundled dist/index.js must contain every transitive
  // dependency. The empty `noExternal: [/.*/]` keeps no module external.
  noExternal: [/.*/],
  dts: false,
  sourcemap: false,
  minify: false,
  onSuccess: async () => {
    const path = 'dist/index.js';
    const bundle = await readFile(path, 'utf8');
    const start = bundle.lastIndexOf('/*! Bundled license information:');
    // Normalize license-comment whitespace without touching executable code or string literals.
    if (start >= 0) await writeFile(path, bundle.slice(0, start) + bundle.slice(start).replace(/[ \t]+$/gm, ''));
  },
});
