/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { globSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { it } from 'vitest';

// The browser fixtures use Vite. Run Next's CSS Modules purity check on every selector,
// including each branch of a selector list and styles not yet imported by a page.
const require = createRequire(import.meta.url);
const postcss = createRequire(require.resolve('next/package.json'))('postcss');
const localByDefault = require('next/dist/compiled/postcss-modules-local-by-default');
const modules = globSync('**/*.module.css', { cwd: import.meta.dirname });

it.each(modules)('scopes selectors to a local class or id in %s', file => {
  const from = join(import.meta.dirname, file);
  postcss([localByDefault({ mode: 'pure' })]).process(readFileSync(from), { from }).sync();
});
