/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import {localDb} from '../runtime-view-perf/local-db.mjs';
import {testCatalog} from './catalog.mjs';
import {testOrders} from './orders-fixture.mjs';

const db=await localDb();
try{
 await db.client.query('BEGIN');
 const result=await testOrders(db.client);
 await db.client.query('ROLLBACK');
 console.log(result);
 await testCatalog(db.client);
}finally{await db.close();}
