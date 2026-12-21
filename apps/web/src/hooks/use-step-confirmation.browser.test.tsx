/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium, expect as ui, type Browser, type Page } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';

let browser: Browser;
/** The dialog's confirm button (POSITIONING-FIX: it says where it leads). */
const CONFIRM = '确认无误，进入下一步';
let code: string;
const entry = fileURLToPath(new URL('./__review_fixture__.jsx', import.meta.url));
beforeAll(async () => {
  const require = createRequire(import.meta.url);
  const { build } = await import(pathToFileURL(createRequire(require.resolve('vitest/package.json')).resolve('vite')).href);
  const bundle = await build({
    configFile: false, logLevel: 'silent', define: { 'process.env.NODE_ENV': JSON.stringify('development') },
    oxc: { jsx: { runtime: 'automatic' } },
    resolve: { alias: { '@': fileURLToPath(new URL('../', import.meta.url)) } },
    plugins: [{ name: 'review-fixture', resolveId(id: string) { if (id === entry) return id; }, load(id: string) {
      if (id === entry) return `import React from 'react'; import {createRoot} from 'react-dom/client';
        import {useStepConfirmation,reviewedStep} from '@/hooks/use-step-confirmation';
        import {StepReviewDialog} from '@/components/opc/step-review-dialog';
        const field=value=>({value,status:'provisional',nature:'decision'});
        const schema=[{id:'audience',title:'受众',required:true}];
        const data=value=>({projectId:'p',roundId:'r',information:{s:{schema,values:{audience:field(value)}}},
          snapshot:{steps:{s:{version:2,reviewVersion:1,valid:false,evidenceIds:[]}}}});
        // After a write or a transition, a read returns what the server would then hold, so a confirmation can finish.
        const served=value=>{const fresh=data(value),write=window.writes.at(-1),save=window.transitions.find(t=>t.action==='save');
          if(write)fresh.information.s.values=write.values;
          fresh.snapshot.steps.s={...fresh.snapshot.steps.s,version:2+window.transitions.length,body:save?.body,
            valid:window.transitions.some(t=>t.action==='confirm')};return fresh;};
        window.reads=[]; window.writes=[]; window.transitions=[];
        function App(){
          const [cache,setCache]=React.useState(data('3公里')); const [error,setError]=React.useState('');
          window.refreshCache=value=>setCache(data(value));
          const c=useStepConfirmation({draftId:'test',ready:true,steps:[{id:'s',title:'受众'}],
            refetch:()=>new Promise(resolve=>window.reads.push((value,fail)=>{
              const fresh=served(value); if(!fail)setCache(fresh);resolve(fail?{error:new Error('offline')}:{data:fresh});})),
            flush:async()=>{},pendingEdits:()=>undefined,releaseEdits:()=>{},
            writeInformation:async input=>{if(window.failWrite)throw new Error('offline');window.writes.push(input)},transition:async input=>window.transitions.push(input),
            run:async fn=>{try{await fn()}catch(e){return e}},nonAnswers:()=>[],onConfirmed:()=>{},setError,setRunning:()=>{}});
          window.c=c;
          return <><p data-testid="cache">{cache.information.s.values.audience.value}</p><p>{error}</p>
            <button onClick={()=>c.confirmNow('s',cache.information.s,undefined,cache.snapshot.steps,false)}>立即核对</button>
            {c.review&&<StepReviewDialog title="受众" schema={schema} reviewed={reviewedStep(c.review)} updates={{}}
              deferred={c.review.deferred} problems={c.review.problems} changed={c.review.changed}
              loading={c.review.loading} loadError={c.review.loadError} busy={c.confirming} error={error}
              onEdit={(id,value)=>c.noteEdit(id,field(value))} onDefer={c.setDeferred}
              onConfirm={()=>c.submit(cache.information.s)} onClose={c.close}/>}</>;
        }
        createRoot(document.getElementById('root')).render(<App/>);`;
    } }],
    build: { write: false, minify: false, lib: { entry, name: 'ReviewTest', formats: ['iife'] } },
  });
  const output = Array.isArray(bundle) ? bundle[0].output : bundle.output;
  code = output.find((item: { type: string }) => item.type === 'chunk').code;
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  browser = await chromium.launch({ executablePath: existsSync(chrome) ? chrome : undefined, headless: true });
}, 30000);
afterAll(async () => { await browser?.close(); });
async function fixture(run: (page: Page) => Promise<void>) {
  const page = await browser.newPage();
  try {
    await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }));
    await page.goto('http://localhost/review'); await page.addScriptTag({ content: code });
    await page.getByRole('button', { name: '立即核对' }).click();
    await run(page);
  } finally { await page.close(); }
}

it('A5a: delayed fresh read replaces the cached dialog baseline before claiming freshness or allowing confirmation', async () => {
  await fixture(async page => {
    expect(await page.getByText(/已刷新为最新/).count()).toBe(0);
    await ui(page.getByLabel('核对：受众')).toHaveValue('3公里');
    await ui(page.getByLabel('核对：受众')).toBeDisabled();
    await ui(page.getByRole('dialog').getByTestId('page-skeleton')).toHaveCount(0);
    await ui(page.getByRole('status')).toHaveText('正在核对最新内容');
    await ui(page.getByText(/已刷新为最新/)).toHaveCount(0);
    await ui(page.getByRole('button', { name: CONFIRM, exact: true })).toBeDisabled();
    // The background query returns after the click; it must not be mistaken for a bound review read.
    await page.evaluate("window.refreshCache('2公里')");
    await ui(page.getByTestId('cache')).toHaveText('2公里');
    await expect.poll(() => page.evaluate('window.reads.length')).toBe(1);
    await page.evaluate("window.reads[0]('2公里')");
    await ui(page.getByLabel('核对：受众')).toHaveValue('2公里');
    await ui(page.getByRole('button', { name: CONFIRM, exact: true })).toBeEnabled();
    expect(await page.evaluate('window.writes')).toEqual([]);
    expect(await page.evaluate('window.transitions')).toEqual([]);
  });
});

it('ignores a late result after closing and reopening the same step', async () => {
  await fixture(async page => {
    await expect.poll(() => page.evaluate('window.reads.length')).toBe(1);
    await page.getByRole('button', { name: '关闭核对' }).click();
    await page.getByRole('button', { name: '立即核对' }).click();
    await expect.poll(() => page.evaluate('window.reads.length')).toBe(2);
    await page.evaluate("window.reads[1]('新弹窗内容')");
    await ui(page.getByLabel('核对：受众')).toHaveValue('新弹窗内容');
    await page.getByLabel('核对：受众').fill('后来手动编辑');
    await page.evaluate("window.reads[0]('旧请求迟到内容')");
    await ui(page.getByLabel('核对：受众')).toHaveValue('后来手动编辑');
  });
});

it('read failure never enables confirmation or claims freshness and can reopen successfully', async () => {
  await fixture(async page => {
    await expect.poll(() => page.evaluate('window.reads.length')).toBe(1);
    await page.evaluate("window.reads[0]('',true)");
    await ui(page.getByText(/读取未完成/)).toBeVisible();
    await ui(page.getByRole('button', { name: CONFIRM, exact: true })).toBeDisabled();
    await ui(page.getByText(/已刷新为最新/)).toHaveCount(0);
    await page.evaluate('window.c.submit({schema:[]})');
    expect(await page.evaluate('window.writes.length')).toBe(0);
    await page.getByRole('button', { name: '关闭核对' }).click();
    await page.getByRole('button', { name: '立即核对' }).click();
    await expect.poll(() => page.evaluate('window.reads.length')).toBe(2);
    await page.evaluate("window.reads[1]('重试读取值')");
    await ui(page.getByLabel('核对：受众')).toHaveValue('重试读取值');
  });
});

it('keeps post-open edits across query refresh and re-reads before allowing a conflicting confirmation', async () => {
  await fixture(async page => {
    await expect.poll(() => page.evaluate('window.reads.length')).toBe(1);
    await page.evaluate("window.reads[0]('2公里')");
    await page.getByLabel('核对：受众').fill('我的后来编辑');
    await page.evaluate("window.refreshCache('外部新内容')");
    await ui(page.getByLabel('核对：受众')).toHaveValue('我的后来编辑');
    await page.getByRole('button', { name: CONFIRM, exact: true }).click();
    await expect.poll(() => page.evaluate('window.reads.length')).toBe(2);
    // Double submission while the pre-confirmation read waits must remain one read and zero writes.
    await page.evaluate('window.c.submit({schema:[{id:"audience",title:"受众",required:true}]})');
    expect(await page.evaluate('window.reads.length')).toBe(2);
    await page.evaluate("window.reads[1]('外部新内容')");
    await ui(page.getByLabel('核对：受众')).toHaveValue('外部新内容');
    await ui(page.getByText(/内容刚刚有变化/)).toBeVisible();
    expect(await page.evaluate('window.writes.length')).toBe(0);
    expect(await page.evaluate('window.transitions.length')).toBe(0);
  });
});

/** Answers every read the confirmation asks for with the same content until `done` holds. */
async function answerReads(page: Page, value: string, done: () => Promise<boolean>) {
  let answered = 0;
  for (let round = 0; round < 50 && !(await done()); round++) {
    const reads = await page.evaluate('window.reads.length') as number;
    for (; answered < reads; answered++) await page.evaluate(`window.reads[${answered}](${JSON.stringify(value)})`);
    await page.waitForTimeout(50);
  }
}

// POSITIONING-FIX (Owner 2026-12-07): one dialog, which says why the items matter, and closes itself once the step is confirmed.
it('the dialog asks to check every item for the final assessment, and closes itself once the confirmation went through', async () => {
  await fixture(async page => {
    const dialog = page.getByRole('dialog');
    await ui(dialog.getByText(/越丰富、越准确，最后的评估结果就越好/)).toBeVisible();
    await expect.poll(() => page.evaluate('window.reads.length')).toBe(1);
    await page.evaluate("window.reads[0]('2公里')");
    await dialog.getByRole('button', { name: CONFIRM, exact: true }).click();
    await answerReads(page, '2公里', async () => await dialog.count() === 0);
    await ui(dialog).toHaveCount(0);
    expect(await page.evaluate('window.transitions.length')).toBe(2);
  });
});

it('a confirmation that stops says why beside the button: an empty required item, then a failed save', async () => {
  await fixture(async page => {
    const dialog = page.getByRole('dialog');
    await expect.poll(() => page.evaluate('window.reads.length')).toBe(1);
    await page.evaluate("window.reads[0]('2公里')");
    await dialog.getByLabel('核对：受众').fill('');
    await dialog.getByRole('button', { name: CONFIRM, exact: true }).click();
    await ui(dialog.getByText('还有 1 项需要处理，已在对应输入框下方标出。')).toBeVisible();
    await ui(dialog.getByRole('alert').first()).toBeInViewport();
    await dialog.getByLabel('核对：受众').fill('1公里');
    await page.evaluate('window.failWrite = true');
    await dialog.getByRole('button', { name: CONFIRM, exact: true }).click();
    await answerReads(page, '1公里', async () => await dialog.getByText(/确认没有完成/).count() > 0);
    await ui(dialog.getByText(/确认没有完成/)).toBeVisible();
    await ui(dialog).toHaveCount(1);
  });
});
