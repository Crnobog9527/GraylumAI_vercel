/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { ReactNode } from 'react';
import { PositionEdits } from '@/components/workspace-v3/position-start/edits';

// The workspace page unmounts on a library visit. Keep the original confirmation alive above both routes.
export default function AppLayout({ children }: { children: ReactNode }) {
  return <PositionEdits>{children}</PositionEdits>;
}
