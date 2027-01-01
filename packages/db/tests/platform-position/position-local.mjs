/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { dailyWorks } from '../work-versions/day-legacy.mjs';
import {localDb,read} from '../runtime-view-perf/local-db.mjs';
import {simulation} from './simulation.mjs';
import {independent} from './independent.mjs';
import {strategy} from './strategy.mjs';
import {legacy} from './legacy.mjs';
import {protection} from './protection.mjs';
import {platforms} from './platforms.mjs';
import {delivery} from './delivery.mjs';
import {recoveryCases} from './recovery.mjs';
import {concurrency} from './concurrency.mjs';

export async function run(db) {
  await db.query(read('packages/db/tests/erasure-b2a/fixture.sql'));
  await db.query(read('packages/db/tests/content-erasure/fixture.sql')
    .replace("gen_random_uuid(),'{}',repeat('b'",`gen_random_uuid(),'{"files":[{"path":"report.md"}]}',repeat('b'`));
  await simulation(db);
  await dailyWorks(db);
  await delivery(db);
  await platforms(db);
  await protection(db);
  await legacy(db);
  await concurrency(db);
  await recoveryCases(db);
  await strategy(db);
  await independent(db);
}
if (process.argv[1]===import.meta.filename) {
  const db=await localDb();
  try { await run(db.client); } finally { await db.close(); }
}
