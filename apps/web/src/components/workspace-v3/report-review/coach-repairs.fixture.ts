/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { readFile } from 'node:fs/promises';
import { expect as ui, type Page } from '@playwright/test';
import { expect, it } from 'vitest';
import { buildWorkspacePage, openTab, ORIGIN } from '../__tests__/workspace-test-harness';

export function checkRepairs(open:(content?:string)=>ReturnType<typeof openTab>) {
  function check(name:string,flag:string,run:(p:Page)=>Promise<void>) {
    it(name,async()=>{
      const {page,errors,close}=await open();
      try {
        page.setDefaultTimeout(3000);
        await page.goto(ORIGIN+'/?'+flag);
        if(flag==='report'||flag==='rich') await entry(page).click();
        await box(page).waitFor();
        await run(page);
        expect(errors).toEqual([]);
      } finally {await close();}
    },20000);
  }
  const box=(p:Page)=>p.getByLabel('给教练发消息');
  const click=(p:Page,name:string)=>p.getByRole('button',{name,exact:true}).click();
  const entry=(p:Page)=>p.getByText('报告与评审',{exact:true});
  async function send(p:Page,text:string) {
    await box(p).fill(text);
    await box(p).press('Enter');
    await p.getByText('正在回复…').waitFor({state:'hidden'});
  }
  for(const mode of ['button','Enter','adopt']) {
    check('unlocks after failure '+mode,'voice',async p=>{
      await send(p,'更直接一点');
      const use=p.getByRole('button',{name:'就用这版（仅预览）'});
      await ui(use).toBeEnabled();
      await p.context().setOffline(true);
      await send(p,'没有发出的问题');
      const retry=p.getByRole('button',{name:'重试',exact:true});
      await ui(retry).toBeVisible();
      await p.context().setOffline(false);
      if(mode==='adopt'){
        await ui(use).toBeEnabled();
        await use.click();
        await ui(p.getByRole('log')).toContainText('已采用');
        await ui(retry).toBeVisible();
        return;
      }
      await box(p).fill('更轻松一点');
      if(mode==='Enter') await box(p).press('Enter');
      else {
        await ui(p.getByLabel('发送',{exact:true})).toBeEnabled();
        await click(p,'发送');
      }
      await ui(retry).toHaveCount(0);
      await ui(p.getByRole('log')).not.toContainText('没有发出的问题');
      await ui(p.getByRole('log')).toContainText('蛋糕也要缓口气');
    });
  }
  check('preserves the second choice on followup','scopes',async p=>{
    await send(p,'选择');
    await click(p,'二');
    await send(p,'追加条件');
    expect(await p.getByRole('button',{name:'二'}).getAttribute('aria-pressed')).toBe('true');
  });
  check('allows unselected and retained multiple choices','scopes&multi',async p=>{
    await send(p,'选择');
    const apply=p.getByText('采用到预览');
    expect(await apply.isDisabled()).toBe(true);
    await click(p,'二');
    await send(p,'追加条件');
    await ui(p.getByRole('button',{name:'二'})).toHaveAttribute('aria-pressed','true');
    await click(p,'一');
    await click(p,'采用到预览');
    expect(await p.evaluate('window.chat.thread.accepted.map(x=>x.text).sort()')).toEqual(['一','二']);
  });
  for(const phrase of ['可以','不用太长','不用改了','不用那么正式','不像我平时说话，再直接一点']) {
    check('understands '+phrase,'voice',async p=>{
      await click(p,'更专业一点');
      await p.locator('ins').first().waitFor();
      await send(p,phrase);
      if(phrase==='可以') expect(await p.locator('ins').count()).toBe(0);
      const profile=await p.getByLabel('文风预览').locator('dl').innerText();
      expect(profile).not.toContain('家人们、');
      expect(profile.includes('专业，少用口头语')).toBe(phrase==='可以'||phrase==='不用太长');
      if(phrase==='不用太长') expect(profile).toContain('短句，一句一件事');
      if(phrase.includes('正式')) expect(profile).toContain('像朋友聊天');
      if(phrase.includes('直接')) expect(profile).toContain('直接，少铺垫');
    });
  }
  check('accepts no exclusions in the third answer','empty',async p=>{
    await click(p,'像和熟客聊天');
    await click(p,'短句，一句一件事');
    await p.getByText('没有特别的',{exact:true}).waitFor();
    await send(p,'不用了');
    expect(await p.getByText('文风草稿预览').count()).toBe(1);
  });
  check('keeps drafts across revisions and merges concurrent patches','scopes',async p=>{
    await p.evaluate("window.chat.change({draft:'没发'}); window.chat.change({notice:'提示'})");
    await ui(box(p)).toHaveValue('没发');
  });
  check('retains draft after a source-only change','scopes',async p=>{
    await box(p).fill('没发');
    await p.evaluate("window.swap({source:'v2'})");
    await ui(box(p)).toHaveValue('没发');
  });
  check('tracks the pending request and ignores obsolete async replies','scopes',async p=>{
    await box(p).fill('等待');await box(p).press('Enter');
    await p.waitForFunction('!!window.release');
    expect(await p.evaluate('!!window.chat.thread.pending')).toBe(true);
    await ui(p.getByRole('button',{name:/取消回复|放弃提问|恢复提问/})).toHaveCount(0);
    await p.evaluate("window.swap({field:'next'})");
    await ui(box(p)).toHaveValue('');
    await send(p,'新问题');
    await p.evaluate('window.release()');
    await ui(p.getByRole('log')).toContainText('返回新问题');
    await ui(p.getByRole('log')).not.toContainText('返回等待');
  });
  check('selects only one proposed option and preserves edits during response','scopes',async p=>{
    await box(p).fill('等待');await box(p).press('Enter');
    await p.waitForFunction('!!window.release');
    await box(p).fill('下一句');await p.evaluate('window.release()');
    await click(p,'二');
    await ui(p.getByRole('button',{name:'二'})).toHaveAttribute('aria-pressed','true');
    await click(p,'采用到预览');
    expect(await p.evaluate('window.chat.thread.values.text')).toBe('二');
    await ui(box(p)).toHaveValue('下一句');
  });
  check('preserves voice drafts but blocks adopting an obsolete suggestion','voice',async p=>{
    await click(p,'更直接一点');await p.locator('ins').first().waitFor();
    await box(p).fill('没发');await p.evaluate('window.revise()');
    await ui(box(p)).toHaveValue('没发');
    await click(p,'就用这版（仅预览）');
    await ui(p.getByRole('log')).toContainText('过期');
    await ui(p.getByLabel('文风预览').locator('dl')).not.toContainText('少铺垫');
  });
  check('ignores IME Escape and protects unsent text','report',async p=>{
    await box(p).fill('选词中');
    await box(p).dispatchEvent('keydown',{key:'Escape',isComposing:true});
    await ui(box(p)).toHaveValue('选词中');
    const prompts:string[]=[];
    p.once('dialog',async dialog=>{
      prompts.push(dialog.message());
      await dialog.dismiss();
    });
    await p.keyboard.press('Escape');
    await ui(entry(p)).toBeFocused();
    await entry(p).click();
    await ui(box(p)).toHaveValue('选词中');
    expect(prompts).toEqual([]);
    await click(p,'关闭报告');
    await ui(entry(p)).toBeFocused();
  });
  check('closes after declining and restores focus even after button removal','report',async p=>{
    await click(p,'写得更具体');await click(p,'不用');await p.keyboard.press('Escape');
    await ui(entry(p)).toBeFocused();
  });
  check('returns focus on explicit close','report',async p=>{
    await click(p,'关闭报告');await ui(entry(p)).toBeFocused();
  });
  for(const phrase of ['不用了','不改了','不像','就用这版',
    '不像我说话，不用改了','不像我说话，不用了','不像我说话，不改了','不像我说话，退回','不像我说话，不用改']) check('recognizes '+phrase,'voice',async p=>{
    await click(p,'更直接一点');await p.locator('ins').first().waitFor();await send(p,phrase);
    await ui(p.locator('ins')).toHaveCount(0);
    await ui(p.getByLabel('文风预览').locator('dl')).not.toContainText('家人们、了');
    expect((await p.getByLabel('文风预览').locator('dl').innerText()).includes('少铺垫')).toBe(phrase==='就用这版');
  });
  check('extends existing tone and stance','voice',async p=>{
    await click(p,'更直接一点');
    await ui(p.locator('ins').first()).toContainText('平实，偶尔自嘲');
    await ui(p.locator('ins').last()).toContainText('有主见，会说清楚原因');
  });
  check('shows rewrite in the log with working intensify, decline and accept','voice',async p=>{
    await click(p,'更直接一点');
    await ui(p.getByRole('log')).toContainText('别急着脱模');
    await click(p,'再明显一点');
    await ui(p.getByRole('log')).toContainText('现在别脱模');
    await click(p,'不像，退回去');
    await ui(p.locator('ins')).toHaveCount(0);
    await click(p,'更轻松一点');await click(p,'就这样');
    await ui(p.getByRole('log')).toContainText('未保存');
    await ui(p.getByLabel('文风预览').locator('dl')).toContainText('像朋友聊天');
  });
  check('allows empty exclusions and correcting them','empty',async p=>{
    for(const name of ['像和熟客聊天','短句，一句一件事','没有特别的']) await click(p,name);
    await p.getByText('文风草稿预览').waitFor();
    await ui(p.getByLabel('文风预览').locator('dl')).not.toContainText('没有特别的');
    await send(p,'禁用词改成赋能、闭环');
    await ui(p.getByLabel('文风预览').locator('dl')).toContainText('赋能、闭环');
  });
  check('shows real 40/40/20 mix only for structured versions','rich',async p=>{
    await ui(p.getByText('每发 10 条，这样分')).toBeVisible();
    expect(await p.locator('i[data-kind]').evaluateAll(nodes=>nodes.map(n=>(n as HTMLElement).style.flexGrow).filter(Boolean))).toEqual(['40','40','20']);
    for(const kind of ['traffic','trust','conversion']){
      const colors=await p.locator('i[data-kind='+kind+']').evaluateAll(nodes=>nodes.map(node=>getComputedStyle(node).backgroundColor));
      expect(colors).toEqual([colors[0],colors[0]]);
    }
    await p.getByText('第 1 版',{exact:true}).click();
    await ui(p.getByText('每发 10 条，这样分')).toHaveCount(0);
  });
  check('exports selected original, not temporary changes or another version','rich',async p=>{
    await click(p,'写得更具体');await click(p,'采用到预览');
    for(const current of [true,false]){
      if(!current) await p.getByText('第 1 版',{exact:true}).click();
      await p.getByText("导出报告",{exact:true}).waitFor(); const file=p.waitForEvent("download");
      await click(p,'导出报告');
      const text=await readFile(await (await file).path(),'utf8');
      expect(text.includes('裱花技巧')).toBe(!current);
      expect(text.includes('烘焙师的定制蛋糕日常')).toBe(current);
      expect(text).not.toContain('下一条就拍');
    }
  });
  check('reverts the adopted chapter preview','report',async p=>{
    await click(p,'写得更具体');await click(p,'采用到预览');
    await click(p,'改回原文');await ui(p.locator('ins')).toHaveCount(0);
  });
  check('retries at the same chapter with the same question','report',async p=>{
    await send(p,'内容方向为什么这样建议？');
    await box(p).fill('第二章');await p.evaluate('window.statusCode(502)');await click(p,'重试');
    await ui(p.getByRole('log')).toContainText('脱模');
    await ui(box(p)).toHaveValue('第二章');
  });
  it('keeps overrides separate from coach activation',async()=>{
    const entry="import v from 'fixture-override'; import { coachPreviewEnabled } from '@/lib/site-config'; window.check=[v,coachPreviewEnabled()]";
    const built=await buildWorkspacePage('',entry,false,false,{'fixture-override':"export default 'stub-ok'"},false);
    const {page,close}=await open(built);
    try {
      await page.goto(ORIGIN);
      expect(await page.evaluate("window.check")).toEqual(['stub-ok',false]);
    } finally {await close();}
  },30000);
}
