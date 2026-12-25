/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import {readFileSync} from 'node:fs';
import {localDb} from '../runtime-view-perf/local-db.mjs';
import {testOrders} from './orders-fixture.mjs';

// Before the companion migration lands, pass its reviewed local SQL via AVATAR_MIGRATION.
const db=await localDb();
try{
 if(!process.env.CI && process.env.AVATAR_MIGRATION) db.sql(readFileSync(process.env.AVATAR_MIGRATION,'utf8'));
 await db.client.query('BEGIN');
 const result=await testOrders(db.client);
 await db.client.query('ROLLBACK');
 console.log(result);
}finally{await db.close();}
