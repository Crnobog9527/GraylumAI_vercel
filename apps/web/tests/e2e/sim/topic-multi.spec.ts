/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test, expect } from './fixtures';
import { db, seed, signIn } from './support';

// Real local app and DB. Only the AI turn is simulated. Use the same fixture and close path as the DB topic tests.
test('TOPIC-MULTI creates, switches, adopts and removes just one conversation', async ({ page }) => {
  test.setTimeout(240_000);
  const sql = db(), actor = seed().users.carol.id;
  for (const file of ['content-erasure/fixture.sql', 'turn-core/report-fixture.sql']) {
    await sql.unsafe(readFileSync(resolve('../../packages/db/tests', file), 'utf8')).simple();
  }
  const [{ src }] = await sql`select turn_test.topic_source(${actor}) src`;
  const path = '/app/positioning/' + src.draft + '/topics';
  const sent: string[] = [];
  let suggested=randomUUID();
  await page.route('**/api/turn/topic', async route => {
    const { draftId, sessionId, requestId, input } = route.request().postDataJSON();
    expect(draftId).toBe(src.draft);
    expect(sessionId).not.toBe(src.topicSession);
    sent.push(sessionId);
    const [{ source }] = await sql`select topic_turn_source_session(${actor},${draftId},${requestId},${sessionId}) source`;
    expect(source.sessionId).toBe(sessionId);
    if(input==='帮我把第一条写成口播稿')return reply(route,sessionId,requestId,input,'请确认写稿要求。\n<!--graylum:write:'+suggested+'-->');
    suggested=randomUUID();
    const body = JSON.stringify([{ id: suggested, platform: src.platform, account: src.account,
      title: '如何在雨天拍街景', brief: '倒影构图', day: '2026-12-23', contentType: 'article' }]);
    await reply(route,sessionId,requestId,input,body);
  });
  async function reply(route:import('@playwright/test').Route,sessionId:string,requestId:string,input:string,body:string){
    const policy = { q: 100, uTurnUsd: 0.1, gCredits: 30, minCredits: 10, uModelCredits: 30, historyItems: 100, inputBytes: 1000,
      limits: { model: 1, paidTools: 0, freeTools: 0 }, stopLoss: { limitUsd: 1000, p: 8, poolSize: 8, uFastUsd: 1, uBigUsd: 5 } };
    const [{ opened }] = await sql`select turn_open(${actor},${sessionId},${requestId},'chat',${sql.json(policy)}) opened`;
    const messages = [{ role:'user', content:input }, { role:'assistant', content:body }];
    await sql`select turn_close(${actor},${opened.turnId},'completed',${sql.json(messages)},true,false,null)`;
    const result = { type:'result', turnId:opened.turnId, body, chargedCredits:0 };
    await route.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify(result)+'\n\n'});
  }
  await signIn(page, 'carol');
  await page.evaluate(id => localStorage.setItem('opc-topic-input:'+id,'原来的草稿'),src.draft);
  await page.goto(path+'?session='+src.topicSession);
  const box = page.getByRole('textbox',{name:'消息'});
  await expect(box).toHaveText('原来的草稿',{timeout:60000});
  const accountChat = page.locator('a[href="/app/chats/' + src.account.slice('topic-'.length) + '"]');
  await expect(accountChat).toContainText('新对话',{timeout:60000});
  await accountChat.click();
  await expect(page.locator('main')).toContainText(src.account,{timeout:60000});
  const create = page.locator('a[href="' + path + '?new=1"]');
  await expect(create).toBeVisible({timeout:60000});
  await create.click();
  await expect(page).toHaveURL(path+'?new=1');
  const start = page.getByRole('button',{name:'开始策划'});
  await expect(start).toBeEnabled({timeout:20000});
  expect(sent).toEqual([]);
  await start.click();
  await expect(page).toHaveURL(/topics\?session=/);
  const second = new URL(page.url()).searchParams.get('session');
  const adopt = page.getByRole('button',{name:'采用这个选题'});
  await expect(adopt).toBeEnabled({timeout:45000});
  await page.reload();
  await expect(adopt).toBeEnabled();
  expect(sent).toEqual([second]);
  await expect(box).toHaveText('');
  await box.fill('第二条的草稿');
  await adopt.click();
  await expect(page.getByRole('link',{name:'继续这条内容工作'})).toBeVisible();
  await page.getByRole('link',{name:/第一周选题/}).first().click();
  await expect(page).toHaveURL(path+'?session='+src.topicSession);
  await expect(box).toHaveText('原来的草稿');
  await expect(adopt).toHaveCount(0);
  await expect(page.getByRole('link',{name:'继续内容工作 →'})).toHaveCount(0);
  await page.goBack();
  await expect(box).toHaveText('第二条的草稿');
  await page.goForward();
  await expect(box).toHaveText('原来的草稿');
  await page.setViewportSize({ width:390, height:844 });
  await page.goto('/app/chats');
  await expect(accountChat).toBeVisible();
  await accountChat.click();
  await expect(create).toBeVisible();
  await page.goto('/app/chats');
  const secondLink = page.locator('a[href="' + path + '?session=' + second + '"]');
  await expect(secondLink).toContainText('对话 2');
  await secondLink.click();
  await expect(box).toHaveText('第二条的草稿');
  await page.goto('/app/chats');
  await page.getByRole('link',{name:/第一周选题/}).first().click();
  await expect(box).toHaveText('原来的草稿');
  await page.goto('/app/chats');
  async function deleteSecond(){
    // The rail closes menus on scroll. Bring the trigger fully into view before opening it.
    const trigger=page.getByRole('button',{name:'对话 2的更多操作'});
    await trigger.evaluate(node=>node.scrollIntoView({block:'center'}));
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    // The list can still move once when its data arrives, which closes the menu again: open it until it stays open.
    const remove=page.getByRole('menuitem',{name:'删除对话',exact:true});
    await expect(async()=>{
      if(!await remove.isVisible())await trigger.click({timeout:2000});
      await remove.click({timeout:2000});
    }).toPass({timeout:30000});
  }
  await deleteSecond();
  await page.getByRole('dialog').getByRole('button',{name:'取消',exact:true}).click();
  await deleteSecond();
  await page.getByRole('dialog').getByRole('button',{name:'放弃并删除',exact:true}).click();
  await expect.poll(async () => (await sql`select count(*)::int as n from opc_topic_workspaces
    where actor_id=${actor} and draft_id=${src.draft} and erased_at is null`)[0].n).toBe(1);
  await page.reload();
  await expect(page.getByRole('link',{name:/第一周选题/}).first()).toBeVisible();
  await expect(page.getByRole('link',{name:/对话 2/})).toHaveCount(0);
  await expect(page.getByText('如何在雨天拍街景',{exact:true})).toHaveCount(0);
  await page.goto('/app/library');
  await expect(page.locator('main').getByText('如何在雨天拍街景',{exact:true}).first()).toBeVisible({timeout:60000});
  await page.goto(path);
  await expect(box).toHaveText('原来的草稿');
  await page.goto(path+'?session='+second);
  await expect(page.getByRole('alert').filter({hasText:'当前工作空间不可用'})).toBeVisible({timeout:30000});
  expect(sent).toEqual([second]);
  // A normal account conversation can enter planning without a separate first-week request.
  await page.goto('/app/chats/'+src.account.slice('topic-'.length));
  const plan='分析定位后给我一批选题，别再用上一周的主题';
  let original='';
  await page.route('**/api/turn',async route=>{
    if(route.request().method()!=='POST')return route.continue();
    const {sessionId,requestId,text}=route.request().postDataJSON();
    expect(text).toBe(plan);
    original=sessionId;
    await reply(route,sessionId,requestId,text,'请确认账号。\n<!--graylum:plan-->');
  },{times:1});
  await box.fill(plan);
  const modal=page.getByRole('dialog');
  await page.getByRole('button',{name:'策划选题',exact:true}).click();
  await modal.getByRole('button',{name:'返回编辑'}).click();
  await expect(box).toHaveText(plan);
  await box.press('Enter');
  await page.getByRole('button',{name:'确认策划要求'}).click({timeout:40000});
  await expect(modal).toContainText(src.account);
  expect(sent).toEqual([second]);
  await modal.getByRole('button',{name:'开始策划'}).click();
  await expect(adopt).toBeEnabled({timeout:45000});
  await expect(page.locator('main')).toContainText(plan);
  const next=new URL(page.url()).searchParams.get('session');
  expect(next).toBe(original);
  expect(sent).toEqual([second,next]);
  await page.goto('/app/runtime?session='+next);
  await expect(page).toHaveURL(path+'?session='+next);
  await expect(adopt).toBeEnabled({timeout:30000});
  expect(sent).toEqual([second,next]);
  await box.fill('帮我把第一条写成口播稿');
  await box.press('Enter');
  await page.getByRole('button',{name:'确认写稿要求'}).click({timeout:40000});
  // The save succeeds, but the shared IP can hit the read limit while refreshing the dialog.
  // Exercise that recovery deterministically. Never repeat a completed save.
  let adoptions=0,readAfter=0;
  page.on('request',request=>{if(request.method()==='POST'&&request.url().includes('opc.adoptTopics'))adoptions++;});
  page.on('response',response=>{
    if(response.status()===429&&response.request().method()==='GET'&&response.url().includes('opc.read'))
      readAfter=Date.now()+(Number(response.headers()['retry-after'])||60)*1000;
  });
  await page.route('**/api/trpc/*opc.read*',route=>route.fulfill({status:429,contentType:'application/json',
    headers:{'retry-after':'1'},body:JSON.stringify({error:'Too many requests'})}),{times:1});
  // Replay the same POST once if the proxy or per-user API limit blocked it before saving.
  await page.route('**/api/trpc/opc.adoptTopics*', async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    const fetchOnce = () => route.fetch({ maxRedirects: 0 });
    let response = await fetchOnce();
    if (response.status() === 429) {
      const headers = response.headers();
      let seconds;
      if (headers['x-ratelimit-remaining'] === '0' && /^\d+$/.test(headers['retry-after'] ?? '')) {
        seconds = Number(headers['retry-after']);
      } else {
        const body = await response.json().catch(() => null);
        // This POST contains only the adoption. Never replay a batch with other results.
        const result = Array.isArray(body) && body.length === 1 ? body[0] : body;
        const data = result?.error?.data;
        if (data?.code === 'TOO_MANY_REQUESTS' && Number.isSafeInteger(data.retryAfter) && data.retryAfter > 0) {
          seconds = data.retryAfter;
        }
      }
      if (seconds !== undefined) {
        // Leave room for concurrent page reads as the sliding window reopens.
        await page.waitForTimeout(seconds * 1000 + 1000);
        response = await fetchOnce();
      }
    }
    await route.fulfill({ response });
  }, { times: 1 });
  const saved = page.waitForResponse(r => r.request().method() === 'POST' && r.url().includes('opc.adoptTopics'), { timeout: 90000 });
  await modal.getByRole('button',{name:'采用这个选题'}).click();
  expect((await saved).status(), '采用选题保存失败').toBe(200);
  const reread=page.getByRole('button',{name:'重新读取对话'});
  await expect(reread).toBeVisible({timeout:30000});
  for(let i=0;i<2;i++){
    await page.waitForTimeout(Math.max(0,readAfter-Date.now())+100);
    const refresh=page.waitForResponse(r=>r.request().method()==='GET'&&r.url().includes('opc.read'));
    await reread.click();
    if((await refresh).status()!==429)break;
  }
  await expect(modal.getByRole('button',{name:'开始写稿'})).toBeEnabled({timeout:30000});
  expect(adoptions).toBe(1);
  const writing:string[]=[];
  await page.route('**/api/turn',async route=>{
    if(route.request().method()!=='POST')return route.continue();
    writing.push(route.request().postData()??'');
    await route.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify({type:'error',code:'TURN_OPEN_FAILED'})+'\n\n'});
  });
  // The combined journeys share an IP. If the proxy throttles one of the work page's
  // reads, wait out its Retry-After and retry that read, never the send.
  let retryAt=0;
  page.on('response',response=>{
    if(response.status()===429&&response.request().method()==='GET'
      &&/runtime\.(choices|view)|opc\.library/.test(new URL(response.url()).pathname)){
      const seconds=Number(response.headers()['retry-after'])||60;
      retryAt=Math.max(retryAt,Date.now()+seconds*1000);
    }
  });
  // The page offers one of two ways to read again: beside the work's name, or alone when the conversation itself was not read.
  const retry=page.getByRole('alert').filter({hasText:'当前工作：'}).getByRole('button',{name:'重试',exact:true})
    .or(page.getByRole('button',{name:'重新读取',exact:true})).first();
  const waitOut=()=>page.waitForTimeout(Math.max(0,retryAt-Date.now())+1000);
  await modal.getByRole('button',{name:'开始写稿'}).click();
  for(let i=0;i<3&&!writing.length;i++){
    await expect.poll(async()=>writing.length>0||(retryAt>0&&await retry.isVisible()),{timeout:30000}).toBe(true);
    if(writing.length)break;
    await waitOut();
    if(!writing.length&&await retry.isVisible())await retry.click();
    await expect(retry).toBeHidden({timeout:30000});
  }
  await expect.poll(()=>writing.length,{timeout:30000}).toBe(1);
  expect(writing[0]).toContain('帮我把第一条写成口播稿');
  retryAt=0;
  await page.reload();
  await expect(box.or(retry).first()).toBeVisible({timeout:30000});
  if(retryAt>0&&await retry.isVisible()){await waitOut();await retry.click();}
  await expect(box).toBeVisible();
  expect(writing).toHaveLength(1);
});
