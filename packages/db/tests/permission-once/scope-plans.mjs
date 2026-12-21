// Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
import assert from 'node:assert/strict';

export async function compareScopePlans(client, actor, other, live, bothVersions) {
  const id = async (sql, args) => (await client.query(sql, args)).rows[0].id;
  const projectId = await id(`INSERT INTO artifact_projects(id,actor_id,module_id,skill_id)
    VALUES (gen_random_uuid(),$1,$2,$3) RETURNING id`, [actor, live.module, live.skill]);
  const workItemId = await id(`INSERT INTO artifact_projects(id,actor_id,module_id,skill_id,work_kind,source_project_id,work_title)
    VALUES (gen_random_uuid(),$1,$2,$3,'script',$4,'scope fixture') RETURNING id`, [actor, live.module, live.skill, projectId]);
  const draftId = await id('SELECT draft_id AS id FROM opc_drafts WHERE project_id=$1', [live.project]);
  const documentId = await id(`INSERT INTO library_documents(actor_id,request_id,kind,format,purpose,filename,status)
    VALUES ($1,gen_random_uuid(),'document','pdf','reference','fixture.pdf','ready') RETURNING id`, [actor]);
  const all = [true,true,true,true];
  const none = [false,false,false,false];
  // 0573 requires a real workspace, even for an old scope without topicId.
  const topic = {kind:'positioning_topic', draftId};
  assert.equal((await client.query('SELECT bill2_scope_allowed_before_library($1,$2) AS ok', [actor,topic])).rows[0].ok, false);
  const sid = await id(`INSERT INTO runtime_sessions(actor_id,scope,start_request_id,start_payload)
    VALUES ($1,$2,gen_random_uuid(),'{}') RETURNING id`, [actor,topic]);
  await client.query(`INSERT INTO opc_topic_workspaces(draft_id,actor_id,request_id,source_version_id,source_hash,
      module_id,skill_id,revision_id,package_hash,session_id,material_revision)
    VALUES ($1,$2,gen_random_uuid(),$3,repeat('e',64),$4,$5,$6,repeat('b',64),$7,1)`,
    [draftId,actor,live.version,live.module,live.skill,live.revision,sid]);
  const cases = [
    [{kind:'positioning_draft', draftId}, all],
    [{kind:'work_item', projectId, workItemId}, all],
    [topic, [false,false,true,true]],
    [{kind:'library_document', documentId}, [false,false,false,true]],
  ];
  await bothVersions(async () => {
    const results = [];
    for (const [scope, own] of cases) {
      for (const [reader, expected] of [[actor, own], [other, none]]) {
        for (let round = 1; round <= 8; round++) {
          // PostgreSQL can retain a custom plan after five calls in auto mode.
          // Exercise both paths deterministically on this same connection.
          if (round === 1) await client.query('SET LOCAL plan_cache_mode=force_custom_plan');
          if (round === 6) await client.query('SET LOCAL plan_cache_mode=force_generic_plan');
          const {rows} = await client.query(`SELECT ARRAY[
            bill2_scope_allowed_before_opc($1,$2), bill2_scope_allowed_before_topic($1,$2),
            bill2_scope_allowed_before_library($1,$2), bill2_scope_allowed_before_memo($1,$2)
          ] AS decisions`, [reader,scope]);
          assert.deepEqual(rows[0].decisions, expected, scope.kind + ' round ' + round);
          results.push(rows[0].decisions);
        }
      }
    }
    return results;
  });
  console.log('PASS four scope kinds across four helpers, owner and other actor, five custom and three generic calls per case');
}
