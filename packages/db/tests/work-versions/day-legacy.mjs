// Copyright (c) 2027 Grayscale Luminary LLC. All rights reserved.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rpc } from '../erasure-b2a/cases.mjs';
import { v2 } from './recovery-fixture.mjs';

export async function dailyWorks(db) {
  const f = await v2(db, { modes: [], withTry: false });
  const { a, b, stageId, one } = f;
  const bindingId = (await f.inv()).accounts.find(row => row.platform === 'tiktok').bindingId;
  const other = randomUUID();
  await db.query(`insert into growth_stages(id,actor_id,business_id,number,starts_on,time_zone)
    values($1,$2,$3,2,current_date-28,'UTC')`, [other,a,b]);
  async function make(kind, modern = false) {
    const slotId = await f.addSlot({ title: kind });
    const { workItemId } = modern ? await f.open(await f.prepare({ ...f.input, slotId }))
      : await f.write('start_work', { slotId, expectedRevision:1, title:kind, platform:'tiktok', bindingId });
    if (kind === 'previous') await db.query('update growth_plan_slots set stage_id=$1 where id=$2',[other,slotId]);
    if (kind === 'hidden') await db.query('update growth_plan_slots set reminder_enabled=false where id=$1',[slotId]);
    if (kind === 'outside') await db.query('update growth_plan_slots set work_item_id=null where id=$1',[slotId]);
    return workItemId;
  }
  const regular = await make('regular');
  const previous = await make('previous'), hidden = await make('hidden'), outside = await make('outside');
  await make('previous', true);
  await make('hidden', true);
  await f.create('tiktok', { tiktok:'video' });
  const deleted = await make('outside'), archived = await make('outside'), erased = await make('outside');
  await db.query(`insert into opc_work_ui(actor_id,work_item_id,deleted,archived)
    values ($1,$2,true,false),($1,$3,false,true)`,[a,deleted,archived]);
  await db.query('update artifact_projects set content_deleted_at=now() where id=$1',[erased]);
  const ids = [previous,hidden,outside].sort();
  const facts = await db.query("select distinct work_id from growth_day_facts($1,$2,$3,'UTC')",[a,b,stageId]);
  for (const id of ids) assert.ok(facts.rows.some(t => t.work_id === id));
  for (const calendar of [false,true]) {
    const result = await rpc(db,'growth_work_summary',a,b,null,calendar);
    assert.equal(result.slots.find(s => s.workItemId === regular)?.legacy,true);
    assert.deepEqual(result.legacyWorks?.sort(),ids);
  }
  await assert.rejects(rpc(db,'growth_work_summary',randomUUID(),b,null,false),/GROWTH_NOT_FOUND/);
  await assert.rejects(rpc(db,'growth_work_summary',a,randomUUID(),null,false),/GROWTH_NOT_FOUND/);
  // A routing ID alone cannot grant access to a task or its saved copy.
  await f.write('save_copy', { workItemId:outside, expectedVersion:0, title:'旧稿', description:'仅本人可见' });
  const copy = () => rpc(db,'growth_work_copy',a,b,outside,null);
  assert.equal((await copy()).copy.title,'旧稿');
  await db.query('begin');
  try {
    await db.query('update bill2_drafts set revoked=true where id=$1',[f.draft]);
    const tasks = await db.query("select work_id from growth_day_facts($1,$2,$3,'UTC') where work_id=$4",[a,b,stageId,outside]);
    assert.equal(tasks.rowCount,0);
    await assert.rejects(copy(),/GROWTH_NOT_FOUND/);
  } finally { await db.query('rollback'); }
  await one('update artifact_projects set content_deleted_at=now() where id=$1',f.tt);
  assert.deepEqual((await rpc(db,'growth_work_summary',a,b,null,false)).legacyWorks,[]);
  console.log('PASS legacy daily works: previous stage, reminders off, no slot, exclusions and inactive account');
}
