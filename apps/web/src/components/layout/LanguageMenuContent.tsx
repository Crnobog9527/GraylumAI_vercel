/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useRef, type ReactElement } from 'react';
import { isReplyLocale, REPLY_LOCALE_LABELS, REPLY_LOCALES, type ReplyLocale } from '@repo/api/src/shared/replyLocales';
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem,
} from '@/components/ui/dropdown-menu';

type Props = { trigger: ReactElement; keyboard: boolean; shown: ReplyLocale; choose: (language: ReplyLocale) => void; saving: boolean; failed: boolean };

export function LanguageMenuContent({ trigger, keyboard, shown, choose, saving, failed }: Props) {
  // The initial key was pressed before Radix mounted its keyboard listener. Hand off that first focus explicitly.
  const firstKeyboardOpen = useRef(keyboard);
  return (
    <DropdownMenu defaultOpen>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56" onFocus={event => {
        if (!firstKeyboardOpen.current || event.target !== event.currentTarget) return;
        firstKeyboardOpen.current = false;
        event.currentTarget.querySelector<HTMLElement>('[role="menuitemradio"]:not([aria-disabled="true"])')?.focus({ preventScroll: true });
      }}>
        <DropdownMenuLabel>语言</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={shown} onValueChange={value => {
          if (isReplyLocale(value)) choose(value);
        }}>
          {REPLY_LOCALES.map(locale => (
            <DropdownMenuRadioItem key={locale} value={locale} disabled={saving}>{REPLY_LOCALE_LABELS[locale]}</DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <p className="px-2 pb-1 pt-2 text-xs leading-snug opacity-70">
          只影响 AI 回复语言，界面仍是简体中文；对话里明确要别的语言时那一次按你说的，改完从下一条回复起生效。
        </p>
        {failed && <p role="alert" className="px-2 pb-1 text-xs" style={{ color: 'var(--color-error)' }}>没有保存成功，请稍后再试。</p>}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
