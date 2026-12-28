/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { readFileSync } from 'node:fs';
import { PRICES_V2 } from './catalog-core.mjs';
import { waffoMapping } from './v2-mapping.mjs';

// Print only. No network or database connection.
if (process.argv[2] === 'template') {
  console.log(JSON.stringify(Object.fromEntries(PRICES_V2.map(p => [p.lookupKey, ''])), null, 2));
} else if (process.argv[2] === 'sql' && process.argv.length === 5) {
  console.log(waffoMapping(process.argv[3], JSON.parse(readFileSync(process.argv[4], 'utf8'))));
} else throw new Error('Expected template or sql <test merchant> <private json file>');
