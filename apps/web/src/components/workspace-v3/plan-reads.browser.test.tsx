/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { chromium, expect as ui, type Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildWorkspacePage, openTab, ORIGIN } from './__tests__/workspace-test-harness';

let browser: Browser;
let html: string;
beforeAll(async () => {
  html = await buildWorkspacePage(`
    window.reads = 0;
    trpc.growth.summary.useQuery = ({businessId}) => {
      const [value, set] = useSummaryState({ cached:true, calendarReady:true, stamp:1 });
      window.reply = set;
      return { ...answer({ businessId, slots:[], publications:[], ...value }), isFetchedAfterMount: !value.cached,
        dataUpdatedAt:value.stamp, isError:!!value.error, error:value.error, errorUpdatedAt:0,
        isEnabled:true, isFetching:false, refetch:() => window.reads++ };
    };
  `, undefined, false, false, {
    '@/components/workspace-v3/workspace-gate': `
      import { createElement as h, useContext, useState } from 'react';
      import { AccountReads, useAccountReads } from '@/components/workspace-v3/account-reads';
      import { Plan, PlanReads } from '@/components/workspace-v3/plan-reads';
      function Reader() {
        const { query, facts } = useContext(Plan);
        return h('output',null,[query.data.stamp, facts.stamp, query.dataUpdatedAt, query.isError].join('/'));
      }
      export function WorkspaceGate() {
        const [view, set] = useState({ tab:'works', platform:'all', brand:{id:'b'} });
        window.change = patch => set(old => ({...old,...patch}));
        return h(AccountReads.Provider, {value:useAccountReads(true)},
          h(PlanReads, {view, businessId:view.brand.id, admitted:true, speculative:false}, h(Reader)));
      }
    `,
  });
  browser = await chromium.launch({ headless:true });
}, 60000);
afterAll(async () => { await browser?.close(); });

it('uses the last verified whole plan and timestamp only for the same editor, keeping real errors and navigation freshness', async () => {
  const { page, errors, close } = await openTab(browser, html);
  try {
    await page.goto(ORIGIN + '/app/workspace?slot=a');
    const output = page.locator('output');
    const reply = async (value: object) => {
      await page.evaluate('window.reply(' + JSON.stringify(value) + ')');
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    };
    await page.waitForFunction('!!window.reply');
    await reply({ stamp:2 });
    await ui(output).toHaveText('2/2/2/false');
    await reply({ stamp:3, calendarReady:false });
    await ui(output).toHaveText('3/3/3/false');
    for (const change of [{calendarReady:true}, {independentWorks:[]}, {dayActorId:'u'}, {planActorId:'u'},
      {positionAvailable:true}, {reviewAvailable:true}]) {
      await reply({ stamp:4, ...change });
      expect(await output.textContent()).toBe('3/3/3/false');
    }
    await reply({ stamp:5, dayActorId:'u', error:'offline' });
    await ui(output).toHaveText('3/3/3/true');
    const stamp = await page.evaluate(() => Date.now());
    await reply({ stamp, dayActorId:'u' });
    await page.evaluate("window.change({platform:'x'})");
    await ui(output).toHaveText('3/3/3/false');
    await page.evaluate("window.change({tab:'topics'})");
    await ui(output).toHaveText([stamp,stamp,stamp,false].join('/'));
    expect(await page.evaluate('window.reads')).toBe(0);
    await reply({ stamp:6 });
    expect(await output.textContent()).toBe([stamp,stamp,stamp,false].join('/'));
    await page.evaluate("history.replaceState(null,'','?slot=b'); dispatchEvent(new PopStateEvent('popstate'))");
    await ui(output).toHaveText('6/6/6/false');
    await reply({ stamp:7, reviewAvailable:true });
    await page.evaluate("window.change({brand:{id:'other'}})");
    await ui(output).toHaveText('7/7/7/false');
    for (const tab of ['schedule','review','goals']) {
      await page.evaluate("window.change({tab:'" + tab + "'})");
      await reply({ stamp:8, dayActorId:'u' });
      await ui(output).toHaveText('8/8/8/false');
      await reply({ stamp:9 });
      await ui(output).toHaveText('9/9/9/false');
    }
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 20000);
