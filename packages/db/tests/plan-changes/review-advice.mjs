/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { rpc } from '../erasure-b2a/cases.mjs';

const ts = createRequire(new URL('../../../api/package.json', import.meta.url))('tsx/cjs/api');
const { readReviewResults, decideReview, reviewCommand } = ts.require('../../../api/src/services/growth/reviewResults.ts', import.meta.url);
const { historyDetail } = ts.require('../../../api/src/shared/growth/history.ts', import.meta.url);
const { transitionDetail } = ts.require('../../../api/src/shared/growth/transition.ts', import.meta.url);

// The only adapter is transport. The actual services compute keys, digests, evidence and lesson IDs from Postgres.
export async function reviewChain(c, a, businessId, stageId, pub, bindingId, slots) {
  const db = { rpc: async (name, args) => {
    assert.ok(['growth_review_results', 'growth_decide_review'].includes(name));
    const params = name === 'growth_review_results' ? [args.a,args.b,args.p_ids,args.p_advice] : [args.a,args.p,args.p_server];
    return { data: await rpc(c, name, ...params), error: null };
  } };
  const read = async () => (await readReviewResults(db, a, { businessId, publicationIds: [pub], advice: true }, true))[0];
  const checkHistory = async (tryId, state) => {
    const history = historyDetail.parse(await rpc(c,'stage_history_detail',a,businessId,stageId));
    const transition = transitionDetail.parse(await rpc(c,'stage_transition_detail',a,businessId,stageId));
    for (const view of [history, transition]) {
      const row = view.tries.find(t => t.id === tryId);
      assert.equal(row.state, state);
      assert.deepEqual(row.basis.facts, [{name:'results',value:0,source:'computed'}]);
    }
  };
  let lessonId;
  for (const [index, slot] of slots.entries()) {
    const view = await read();
    const item = view.advice.find(x => x.key === (index ? 'continue' : 'opening-0'));
    assert.ok(item, JSON.stringify(view.advice));
    const submit = target => decideReview(db, a, reviewCommand.parse({
      businessId, requestId: randomUUID(), publicationId: pub, expectedPublicationRevision: view.revision,
      digest: view.digest, adviceKey: item.key, decision: target ? 'accepted' : 'rejected', target,
    }), true);
    if (index === 1) await checkHistory((await submit(null)).tryId, 'rejected');
    const receipt = await submit({ kind:'slot', id:slot, expectedRevision:1, contentVersionId:null, copyVersionId:null });
    assert.deepEqual((await read()).saved, {tryId:receipt.tryId,item});
    if (index) {
      assert.equal(receipt.lessonId,lessonId);
      await checkHistory(receipt.tryId,'accepted');
    } else {
      lessonId = receipt.lessonId;
      assert.ok(lessonId);
    }
    if (index === slots.length - 1) break;
    const { workItemId } = await rpc(c,'growth_start_work',a,{businessId,requestId:randomUUID(),platform:'youtube',
      title:'后续作品',slotId:slot,expectedRevision:1,bindingId});
    pub = (await c.query(`insert into growth_publications(actor_id,business_id,work_item_id,platform,source,state,published_at)
      values($1,$2,$3,'youtube','manual','published',clock_timestamp()) returning id`,[a,businessId,workItemId])).rows[0].id;
  }
  assert.equal((await c.query('select count(*)::int n from growth_tries where lesson_id=$1',[lessonId])).rows[0].n,3);
}
