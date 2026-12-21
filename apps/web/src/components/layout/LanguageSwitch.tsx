/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { cloneElement, useEffect, useRef, useState } from 'react';
import { Languages } from 'lucide-react';
import { REPLY_LOCALE_LABELS } from '@repo/api/src/shared/replyLocales';
import { useSetReplyLanguage } from '@/hooks/use-set-reply-language';
import { trpc } from '@/trpc/client';

const loadMenu = () => import('./LanguageMenuContent');
const warmMenu = () => { void loadMenu().catch(() => {}); };

const SHORT = { 'zh-Hans': '简', 'zh-Hant': '繁', en: 'EN' } as const;

/**
 * CHAT-LANGUAGE (Owner 2026-10-25): the language switch on the right of the signed-in top bars, the only place the AI reply
 * language is changed ("在顶部导航栏的右边有语言切换就可以了"). The interface itself stays in Simplified Chinese for now,
 * which the menu says in one line, with what the setting does.
 */
export function LanguageSwitch({ className, idleAfter }: { className?: string; idleAfter?: 'content' | 'conversation' }) {
  const profile = trpc.user.getUserProfile.useQuery();
  const { shown, choose, saving, failed } = useSetReplyLanguage(profile.data?.reply_language);
  const [Menu, setMenu] = useState<typeof import('./LanguageMenuContent').LanguageMenuContent>();
  const [intent, setIntent] = useState<'keyboard' | 'pointer' | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const button = useRef<HTMLButtonElement>(null);

  // These pages opt in only once their real data is on screen. The second frame follows a paint of that commit.
  useEffect(() => {
    const node = button.current;
    if (!idleAfter || !shown || Menu || intent || !node) return;
    let frame = 0, idle: number | undefined, timer: number | undefined;
    let observer: MutationObserver | undefined;
    const visible = () => document.visibilityState === 'visible' && node.getClientRects().length > 0;
    // Tiptap mounts its editable DOM after the transcript. A slow editor gets first use of the main thread.
    const workspace = idleAfter === 'conversation' ? node.closest('[data-area="chat"]') : null;
    const hasContent = () => idleAfter !== 'conversation' || !!workspace?.querySelector('main [role="textbox"][contenteditable="true"]');

    function cancel() {
      observer?.disconnect();
      cancelAnimationFrame(frame);
      if (idle !== undefined) window.cancelIdleCallback(idle);
      if (timer !== undefined) window.clearTimeout(timer);
    }
    function warm() {
      if (!visible()) return;
      if (!hasContent()) { schedule(); return; }
      document.removeEventListener('visibilitychange', schedule);
      warmMenu();
    }
    function afterPaint() {
      if (!visible()) return;
      if (typeof window.requestIdleCallback === 'function') idle = window.requestIdleCallback(warm);
      else timer = window.setTimeout(warm, 150);
    }
    function schedule() {
      cancel();
      if (!visible()) return;
      if (hasContent()) {
        frame = requestAnimationFrame(() => { frame = requestAnimationFrame(afterPaint); });
      } else if (workspace) {
        observer = new MutationObserver(() => { if (hasContent()) schedule(); });
        observer.observe(workspace, { childList: true, subtree: true });
      }
    }
    schedule();
    document.addEventListener('visibilitychange', schedule);
    return () => { document.removeEventListener('visibilitychange', schedule); cancel(); };
  }, [idleAfter, shown, Menu, intent]);

  // A focus or a touch starts the download. Keep the original button in place until the user actually opens it.
  useEffect(() => {
    if (!intent || Menu) return;
    let active = true;
    const cancel = () => { active = false; setIntent(null); };
    const outside = (event: Event) => {
      if (!button.current?.contains(event.target as Node)) cancel();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Tab' || event.key === 'Escape') cancel();
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside, true);
    document.addEventListener('keydown', key, true);
    window.addEventListener('blur', cancel);
    void loadMenu().then(({ LanguageMenuContent }) => {
      if (active) setMenu(() => LanguageMenuContent);
    }).catch(() => {
      if (active) { setLoadFailed(true); cancel(); }
    });
    return () => {
      active = false;
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside, true);
      document.removeEventListener('keydown', key, true);
      window.removeEventListener('blur', cancel);
    };
  }, [intent, Menu]);

  if (!shown) return null;
  const trigger = <button ref={button} type="button" aria-label={`语言：${REPLY_LOCALE_LABELS[shown]}`}
    className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs ${className ?? ''}`}>
    <Languages aria-hidden="true" className="h-4 w-4" /><span>{SHORT[shown]}</span>
  </button>;
  if (Menu) return <Menu trigger={trigger} keyboard={intent === 'keyboard'}
    shown={shown} choose={choose} saving={saving} failed={failed} />;
  return <>
    {cloneElement(trigger, {
      'aria-haspopup': 'menu', 'aria-expanded': false, 'aria-busy': intent ? true : undefined,
      onFocus: warmMenu, onPointerDown: warmMenu,
      onClick: (event: React.MouseEvent) => setIntent(intent ? null : event.detail === 0 ? 'keyboard' : 'pointer'),
      onKeyDown: (event: React.KeyboardEvent) => {
        if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          if (!event.repeat) setIntent('keyboard');
        }
      },
    })}
    {loadFailed && <span role="alert">语言菜单加载失败，请刷新页面后重试。</span>}
  </>;
}
