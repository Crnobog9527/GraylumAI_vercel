'use client';
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { ReactNode } from 'react';
import { GlobalHeader } from '@/components/opc/rail-view';
import { LanguageSwitch } from '@/components/layout/LanguageSwitch';
import { useDataReviewOn } from '@/components/opc/use-data-review-on';
import light from '@/components/design/light-tokens.module.css';
import backdrop from './profile-backdrop.module.css';
import phone from './profile-mobile.module.css';

/**
 * Light page shell of the profile center (DESIGN.md "Profile center"): the workbench's global top bar (logo and the main pages;
 * a phone keeps 首页 / 对话 / 个人中心 in the bar) on the light canvas. `onOpenNav` is the phone menu button
 * of the bar; the profile page uses it to open its own section menu.
 */
export function ProfileShell({ children, onOpenNav, foot, idleMenuReady }: {
  children: ReactNode; idleMenuReady?: boolean; onOpenNav?: () => void;
  /** What is fixed to the screen's foot (a phone's bottom bar). Outside the content, whose entrance moves it: a moved box would
   *  carry the fixed bar along with the page instead of leaving it on the screen's edge. */
  foot?: ReactNode;
}) {
  const dataReview = useDataReviewOn();
  return (
    <div className={`${light.light} ${backdrop.shell} ${phone.shell} min-h-screen`} data-profile-shell>
      {/* Decoration only: the drifting pools of light behind the cards (profile-backdrop.module.css). */}
      <div className={backdrop.backdrop} aria-hidden="true" />
      <GlobalHeader area="profile" dataReview={dataReview} onOpenNav={onOpenNav}
        end={<LanguageSwitch idleAfter={idleMenuReady ? 'content' : undefined} />} />
      <div className={backdrop.content}>{children}</div>
      {foot}
    </div>
  );
}
