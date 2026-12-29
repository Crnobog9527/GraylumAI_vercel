import { expect, test } from './fixtures';

import { db, replies, resetSim, seed, signIn, startFreeChat, watchPage } from './support';

/**
 * UI-FINISH: after a reload the open conversation and the sidebar list are on screen at once from what this browser saved, with no
 * "loading" words, even while every read to the server is held; and a different user signing in on the same browser sees none of it.
 */
test.beforeEach(resetSim);

const WAITING_WORDS = /正在读取|读取中|加载中/;
const HOLD = /\/api\/(turn|trpc)/;

test('a reload shows the last conversation and the list at once, and another user sees none of it', async ({ page, context }) => {
  const evidence = watchPage(page);
  const hydrationErrors: string[] = [];
  page.on('pageerror', error => { if (/hydrat/i.test(error.message)) hydrationErrors.push(error.message.slice(0, 120)); });
  page.on('console', message => { if (message.type() === 'error' && /hydrat/i.test(message.text())) hydrationErrors.push(message.text().slice(0, 120)); });
  await signIn(page, 'alice');
  const session = await startFreeChat(page, '用两句话说明新账号为什么要先想清楚给谁看。');
  await expect(replies(page).first()).toBeVisible({ timeout: 120_000 }).catch(async error => { await evidence('after the reply'); throw error; });
  // The page saves a moment after a read changes, and a read that was still out when the reply showed would have no saved copy to show after
  // the reload (its placeholder would then stay, with every read held). So wait for the live page to be done reading, and for what it saved to
  // stop changing, instead of a fixed pause that a slow runner can overrun.
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  const saved = () => page.evaluate(() => JSON.stringify(Object.entries(localStorage).filter(([key]) => key.startsWith('graylum:'))));
  let before = '';
  await expect.poll(async () => { const now = await saved(); const same = now === before && now !== '[]'; before = now; return same; },
    { message: 'what the page saved has stopped changing', intervals: [1000] }).toBe(true);

  // Hold every read to the server: whatever shows up in the first frames can only come from the saved copy.
  await page.route(HOLD, () => new Promise(() => undefined));
  // Any frame in which the page's own scripts have drawn a placeholder counts, however short: the saved copy must be there from the first
  // render. (The server's HTML, before any script ran, cannot know what this browser saved; that is the server-side prefetch left for later.)
  await page.addInitScript(() => {
    const seen = window as unknown as { __placeholderSeen: boolean };
    seen.__placeholderSeen = false;
    new MutationObserver(() => {
      for (const node of document.querySelectorAll('[aria-busy="true"]'))
        if (Object.keys(node).some(key => key.startsWith('__reactFiber$'))) seen.__placeholderSeen = true;
    }).observe(document, { childList: true, subtree: true });
  });
  // Wait for the document's own scripts (the load event), then for the saved copy: the saved copy is drawn by those scripts, and under
  // `next dev` on a starved runner they can arrive many seconds late (CI runs showed only the empty frame for 15 s, with no request from the
  // page yet). The 15 s below is then the time from the scripts to the content, not the time to download the dev bundles.
  await page.reload({ waitUntil: 'load' });
  await expect(page.getByText(/测试测试/).first()).toBeVisible({ timeout: 15_000 }).catch(async error => { await evidence('held reload'); throw error; });
  await expect(replies(page).first()).toBeVisible();
  // The full interface, not a placeholder: the input box is there and can be typed into while the reads are still held.
  await page.getByRole('textbox').first().click();
  await page.keyboard.insertText('草稿');
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0).catch(async error => {
    // Which placeholder stayed, and what holds it: the next failure of this line should say it.
    const busy = await page.evaluate(() => [...document.querySelectorAll('[aria-busy="true"]')].map(node => ({
      label: node.getAttribute('aria-label'), testid: node.getAttribute('data-testid'),
      path: (() => { const names: string[] = []; for (let n: Element | null = node; n && names.length < 6; n = n.parentElement) names.push(n.tagName.toLowerCase() + (n.getAttribute('data-testid') ? `[${n.getAttribute('data-testid')}]` : '')); return names.join(' < '); })(),
    })));
    console.log('busy placeholders after the held reload:', JSON.stringify(busy), 'saved keys:', await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('graylum:'))));
    await evidence('held reload, still busy');
    throw error;
  });
  expect(await page.evaluate(() => (window as unknown as { __placeholderSeen: boolean }).__placeholderSeen), 'no placeholder in any frame').toBe(false);
  await expect(page.locator('body')).not.toContainText(WAITING_WORDS);
  expect(await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('graylum:')).length)).toBeGreaterThan(0);

  expect(hydrationErrors, 'the saved copy never makes the server HTML and the first client render disagree').toEqual([]);

  // Phone width: the same first frame, nothing overflowing sideways.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByText(/测试测试/).first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'no sideways scroll at 390px').toBe(true);
  await page.screenshot({ path: test.info().outputPath('reload-390.png'), fullPage: false });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.unroute(HOLD);

  // Another user on the same browser: nothing of the first user's saved data is shown, and it is not kept.
  await context.clearCookies();
  await page.route(HOLD, () => new Promise(() => undefined));
  await page.goto('/login', { waitUntil: 'commit' });
  await page.unroute(HOLD);
  await signIn(page, 'bob');
  await page.goto(`/app/runtime?session=${session}`);
  await page.waitForTimeout(3_000);
  await expect(page.getByText(/测试测试/)).toHaveCount(0);
  const kept = await page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith('graylum:')).map(([, value]) => value).join(''));
  expect(kept, 'the first user\'s saved data is gone').not.toContain(seed().users.alice.id);
  expect(kept).not.toContain('测试测试');
});

// A slow network or phone: until the page's scripts arrive the signed-in page is the empty frame (top bar, side column, input box
// position), never a white page, and it holds nothing of anyone's data.
test('before the scripts load, a signed-in page is the empty frame, not a white page', async ({ page }) => {
  await signIn(page, 'alice');
  await page.goto('/app/positioning');
  await page.waitForTimeout(3_000);
  await page.route(/\/_next\/static\/.*\.js/, route => route.abort());
  await page.goto('/app/positioning', { waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('signed-in-shell')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('body')).not.toContainText(seed().users.alice.email);
  await expect(page.locator('body')).not.toContainText(WAITING_WORDS);
  await page.screenshot({ path: test.info().outputPath('before-scripts.png') });
});

test('returning from the library keeps the selected draft during and after confirmation', async ({ page }) => {
  const sql = db();
  const actor = seed().users.bob.id;
  await sql`update profiles set membership_level='pro' where id=${actor}`;
  const access = { version: 1, enabled: true, userIds: [actor] };
  await sql`insert into system_settings(key,value) values('workspace_v3',${sql.json(access)})
    on conflict(key) do update set value=excluded.value`;
  await signIn(page, 'bob');
  const start = async (businessId: string | null) => {
    const response = await page.request.post('/api/trpc/opc.start', {
      data: { mode: 'manual', registration: 'sim-positioning', requestId: crypto.randomUUID(), businessId },
    });
    expect(response.status()).toBe(200);
    return (await response.json()).result.data.businessId as string;
  };
  await start(await start(null));
  await page.goto('/app/workspace');
  const select = page.getByLabel('选择定位记录');
  const field = page.getByRole('textbox', { name: '目标', exact: true }).first();
  await expect(select.locator('option')).toHaveCount(2);
  const [second] = await select.selectOption({ index: 1 });
  const answer = '增加周末预约，按每周到店人数核对';
  await field.fill(answer);
  const roundTrip = async () => {
    await page.getByRole('navigation', { name: '全局导航' }).getByRole('link', { name: '资料库' }).click();
    await page.waitForURL(url => url.pathname === '/app/library');
    await expect(select).toHaveCount(0);
    await page.goBack();
    await expect(select).toHaveValue(second);
    await expect(field).toHaveValue(answer);
  };

  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const writes: string[] = [];
  await page.route('**/api/trpc/opc.confirmStep*', async route => {
    const input = route.request().postDataJSON();
    writes.push((input[0] ?? input).draftId);
    await waiting;
    await route.continue();
  });
  try {
    await page.getByRole('button', { name: '确认这一步', exact: true }).first().click();
    await expect.poll(() => writes).toEqual([second]);
    await roundTrip();
    await expect(select).toBeDisabled();
    await expect(page.getByRole('button', { name: '确认中…' })).toBeDisabled();
  } finally { release(); }
  await expect(page.getByText(/已确认 1 \/ 3 步/).first()).toBeVisible();
  await expect(select).toBeEnabled();
  await roundTrip();
  await expect(select).toBeEnabled();
  expect(writes).toEqual([second]);
  expect(await page.evaluate(value => JSON.stringify([localStorage, sessionStorage]).includes(value), answer)).toBe(false);

  // Leaving the workspace is safe. Only an explicit logout can discard the other draft.
  const dialogs: string[] = [];
  let accept = false;
  let logouts = 0;
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/logout')) logouts++;
  });
  page.on('dialog', async dialog => {
    dialogs.push(dialog.type());
    if (accept) await dialog.accept();
    else await dialog.dismiss();
  });
  await select.selectOption({ index: 0 });
  await field.fill('保留这一份未保存的修改');
  const profile = page.getByRole('link', { name: '个人中心', exact: true }).first();
  const logout = page.getByRole('button', { name: '退出登录', exact: true });
  await profile.click();
  await expect(logout).toBeVisible();
  expect(dialogs).toEqual([]);
  await logout.click();
  await expect.poll(() => dialogs.length).toBe(1);
  expect(logouts).toBe(0);
  expect(dialogs).toEqual(['confirm']);
  expect((await page.request.get('/api/trpc/opc.businesses')).status()).toBe(200);
  await page.goBack();
  await expect(field).toHaveValue('保留这一份未保存的修改');
  await profile.click();
  accept = true;
  await logout.click();
  await page.waitForURL(url => url.pathname === '/');
  expect(dialogs).toEqual(['confirm', 'confirm']);
  expect(logouts).toBe(1);
});
