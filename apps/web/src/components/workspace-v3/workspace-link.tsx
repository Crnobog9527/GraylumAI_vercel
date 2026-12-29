'use client';
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { MouseEvent, ReactNode } from 'react';

/**
 * A page of the shell as a real link (it can be copied or opened in a new tab). A plain click changes the page in place instead,
 * so the history entry can remember where it came from.
 */
export function WorkspaceLink({ href, onOpen, current, className, children }: {
  href: string; onOpen: () => void; current: boolean; className?: string; children: ReactNode;
}) {
  const press = (event: MouseEvent) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (!current) onOpen();
  };
  return <a href={href} data-workspace-link="" className={className} aria-current={current ? 'page' : undefined} onClick={press}>{children}</a>;
}
