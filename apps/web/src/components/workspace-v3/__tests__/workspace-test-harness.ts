/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import tailwind from '@tailwindcss/postcss';
import type { Browser, Page } from '@playwright/test';

/**
 * For the browser tests of this folder: the real gate and shell with the app's own CSS in one page, with only the server's answers,
 * the language switch and Next's own parts replaced. Nothing here is part of the app.
 */
const src = fileURLToPath(new URL('../../../', import.meta.url));
const entry = fileURLToPath(new URL('./__workspace_v3_fixture__.js', import.meta.url));
export const ORIGIN = 'https://workspace.test';

const STUBS: Record<string, string> = {
  'next/link': `import { createElement } from 'react';
    export default function Link({ prefetch, replace, ...props }) {
      return createElement('a', { ...props, onClick: event => {
        if (!replace) return;
        event.preventDefault(); window.location.replace(props.href);
      } });
    }`,
  'next/navigation': `export const useRouter = () => ({ push: href => { window.location.href = href; } });
    export const notFound = () => { throw new Error('NOT_FOUND'); };`,
  'next/dynamic': `import { createElement, lazy, Suspense } from 'react';
    export default function dynamic(load, { loading }) {
      const Part = lazy(() => load().then(part => ({ default: part })));
      return props => createElement(Suspense, { fallback: createElement(loading) }, createElement(Part, props));
    }`,
  '@/trpc/client': `import { SAMPLE_WORKSPACE } from '@/components/workspace-v3/sample-data';
    import { useState as useSummaryState } from 'react';
    const answer = data => ({ data, isFetchedAfterMount: data !== undefined, isPending: data === undefined, isSuccess: data !== undefined, error: null });
    export const trpc = {
      firstLoop: { access: { useQuery: () => answer(null) } },
      workspaceV3: { access: { useQuery: () => {
        const [retried, retry] = useSummaryState(false);
        if (window.testAccess !== 'failed') return answer(window.testAccess);
        return retried ? answer({ enabled: true }) : { data: undefined, isPending: false, isError: true,
          isFetchedAfterMount: true, error: new Error('x'), refetch: () => retry(true) };
      } },
        summary: { useQuery: (_, options) => {
          // What the server sends: the sample stands in for it (with its mark) unless the test gives an answer of its own.
          const [tries, setTries] = useSummaryState(0), given = window.testSummary;
          if (options.enabled === false) return { data: undefined, isPending: true };
          const rest = { isFetching: false, refetch: () => setTries(tries + 1) };
          if (given === 'failed' && !tries) return { data: undefined, isPending: false, isError: true, isFetchedAfterMount: true, error: new Error('x'), ...rest };
          return { ...answer(given === 'pending' ? undefined : given && given !== 'failed' ? given : SAMPLE_WORKSPACE), ...rest };
        } } },
      user: { getUserProfile: { useQuery: () => answer({ id: 'u1', nickname: '小王', avatar_url: null }) } },
    };`,
  '@/hooks/use-credits': `export const useCreditsBalance = () => ({ credits: 12345, status: 'ready' });`,
  '@/components/layout/LanguageSwitch': `import { createElement } from 'react';
    export const LanguageSwitch = () => createElement('button', { type: 'button', 'aria-label': '语言：简体中文',
      style: { padding: '4px 8px', fontSize: 12 } }, '简');`,
};

export async function buildWorkspacePage(extraClient = "", realClientEntry?: string, scheduleDrafts = false, topicPreview = false,
  overrides: Record<string, string> = {}, coachPreview = false): Promise<string> {
  const stubs = { ...STUBS, ...overrides };
  const require = createRequire(import.meta.url);
  const { build } = await import(pathToFileURL(createRequire(require.resolve('vitest/package.json')).resolve('vite')).href);
  const bundle = await build({
    configFile: false, logLevel: 'silent', define: {
      'process.env.NEXT_PUBLIC_COACH_PREVIEW': JSON.stringify(coachPreview ? '1' : '0'),
      'process.env.NEXT_PUBLIC_TOPIC_PREVIEW': JSON.stringify(topicPreview ? '1' : '0'),
      'process.env.NEXT_PUBLIC_WORKSPACE_SCHEDULE_DRAFTS': JSON.stringify(scheduleDrafts ? '1' : '0'),
      'process.env.NODE_ENV': JSON.stringify('development'), 'process.env': '({})' },
    oxc: { jsx: { runtime: 'automatic' } }, css: { postcss: { plugins: [tailwind({ base: src })] } }, resolve: { alias: { '@': src } },
    plugins: [{ name: 'workspace-v3-fixture', enforce: 'pre', resolveId(id: string) {
      if (id === entry) return id;
      if (realClientEntry && (id.includes("trpc/client") || id.includes("hooks/use-credits"))) return null;
      const key = Object.keys(stubs).find(name => name === id || (name.startsWith('@/') && id.replace(/\.(tsx?)$/, '').endsWith(name.slice(1))));
      return key ? `\0stub:${key}` : undefined;
    }, load(id: string) {
      if (id === '\0stub:@/trpc/client') return STUBS['@/trpc/client'] + `
        trpc.growth = { summary: { useQuery: ({businessId}) => ({ isFetchedAfterMount: true, data: {businessId, stage: null, today:'2026-12-26', asOf:'2026-12-26T06:00:00Z',
          days:[], goals:[], slots:[], lessons:[], tries:[], publications:[], connections:[], undated:[], waiting:[] } }) } };
        // The published canvas mounts the goal form immediately. Writes still need explicit fixtures.
        trpc.growth.acceptGoals = trpc.growth.saveSlots = { useMutation: () => ({}) };
        trpc.user.getEntitlements = { useQuery: () => answer({ level: 'pro' }) };
        trpc.useUtils = () => ({});
        trpc.opc = { read: { useQuery: () => answer(null) }, library: { useQuery: () => answer({ businesses: [] }) }, catalog: { useQuery: () => answer([]) }, start: { useMutation: () => ({}) }, businesses: { useQuery: () => ({ isFetchedAfterMount: true, data: [] }) } };
      ` + extraClient;
      if (id.startsWith('\0stub:')) return stubs[id.slice(6)];
      if (id !== entry) return undefined;
      if (realClientEntry) return realClientEntry;
      return `import { Component, createElement } from 'react'; import { createRoot } from 'react-dom/client';
        import '@/app/globals.css'; import { WorkspaceGate } from '@/components/workspace-v3/workspace-gate';
        import AppLayout from '@/app/(zh-hans)/app/layout';
        import { TryWorkspaceLink } from '@/components/workspace-v3/try-workspace-link';
        class Boundary extends Component { state = {}; static getDerivedStateFromError(error) { return { error }; }
          render() { return this.state.error ? createElement('p', { id: 'stopped' }, this.state.error.message) : this.props.children; } }
        createRoot(document.getElementById('root')).render(createElement(Boundary, null,
          createElement(AppLayout, null, createElement(window.location.pathname === '/app/workspace' ? WorkspaceGate : TryWorkspaceLink))));`;
    } }],
    build: { write: false, minify: false, cssCodeSplit: false, lib: { entry, name: 'WorkspaceV3Test', formats: ['iife'] } },
  });
  const output: { type: string; fileName: string; code?: string; source?: string }[] = Array.isArray(bundle) ? bundle[0].output : bundle.output;
  const code = output.find(item => item.type === 'chunk')?.code ?? '';
  const css = output.filter(item => item.type === 'asset' && item.fileName.endsWith('.css')).map(item => item.source).join('\n');
  return '<!doctype html><html lang="zh-Hans" data-first-paint="light"><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width,initial-scale=1">'
    + `<style>${css}</style><body><div id="root"></div><script>${code.replaceAll('</script', '<\\/script')}</script></body></html>`;
}

export type Access = { enabled: boolean } | 'failed' | undefined;

/** A tab of the fixture site; every address of it answers with the same page. Script errors are collected in `errors`. */
export async function openTab(browser: Browser, html: string, options: { width?: number; height?: number; access?: Access; touch?: boolean; summary?: unknown } = {}) {
  const context = await browser.newContext({ viewport: { width: options.width ?? 1440, height: options.height ?? 900 }, hasTouch: options.touch });
  const page: Page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => route.request().isNavigationRequest()
    ? route.fulfill({ contentType: 'text/html', body: html }) : route.fulfill({ status: 204, body: '' }));
  await page.route('**/graylum-logo.png', route => route.fulfill({
    path: fileURLToPath(new URL('../../../../public/graylum-logo.png', import.meta.url)),
  }));
  const access = 'access' in options ? options.access : { enabled: true };
  await page.addInitScript(value => { Object.assign(window, value); }, { testAccess: access, testSummary: options.summary });
  return { page, errors, close: () => context.close() };
}
