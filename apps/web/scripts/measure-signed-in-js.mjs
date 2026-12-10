// Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

// Run after the production build. Next emits these four HTML documents with the initial chunk URLs.
const build = resolve(process.argv[2] ?? 'apps/web/.next');
const routes = ['app', 'app/runtime', 'app/library', 'app/profile'];
for (const route of routes) {
  const html = readFileSync(resolve(build, 'server/app', route + '.html'), 'utf8');
  const paths = new Set();
  for (const [tag] of html.matchAll(/<(?:script|link)\b[^>]*>/gi)) {
    if (/\bnomodule\b/i.test(tag)) continue;
    if (tag.startsWith('<link') && !/\bas="script"/.test(tag)) continue;
    const path = tag.match(/\b(?:src|href)="\/_next\/(static\/chunks\/[\w.~-]+\.js)"/)?.[1];
    if (path) paths.add(path);
  }
  if (!paths.size) throw new Error('No initial scripts in /' + route);
  const files = [...paths].map(path => {
    const bytes = readFileSync(resolve(build, path));
    return { path, raw: bytes.length, gzip: gzipSync(bytes, { level: 6 }).length };
  }).sort((a, b) => b.raw - a.raw);
  const sum = field => files.reduce((total, file) => total + file[field], 0);
  console.log(JSON.stringify({ route: '/' + route, raw: sum('raw'), gzip: sum('gzip'), files }));
}
