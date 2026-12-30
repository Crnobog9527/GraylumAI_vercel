/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';
import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { WORKSPACE_PATH } from '../workspace-url';
import { useWorkspaceHistory } from '../workspace-history';

type Destination = { actor: string; businessId: string; draftId: string; roundId: string };
type Target = Destination & { failed: boolean; origin: string };
type Opening = {
  target?: Target;
  open: (destination: Destination) => void;
  update: (target: Target, action: 'retry' | 'failed' | 'clear') => void;
};
const Context = createContext<Opening | null>(null);

// Keep the destination above both the draft filter and account remounts. A different
// workspace visit must never accept a completion from a previous visit, even after Back.
export function GoalTargetProvider({ children }: { children: ReactNode }) {
  const { search } = useWorkspaceHistory();
  const [target, set] = useState<Target>();
  const visit = useMemo(() => ({ search, active: false }), [search]);
  useLayoutEffect(() => {
    visit.active = true;
    return () => { visit.active = false; };
  }, [visit]);
  if (target && target.origin !== search) set(undefined);
  const open = useCallback((destination: Destination) => {
    if (!visit.active || location.pathname !== WORKSPACE_PATH || location.search !== visit.search) return;
    set(current => current ?? { ...destination, origin: visit.search, failed: false });
  }, [visit]);
  const update = useCallback<Opening['update']>((expected, action) => {
    set(current => current !== expected ? current : action === 'clear' ? undefined : { ...current, failed: action === 'failed' });
  }, []);
  return <Context.Provider value={{ target, open, update }}>{children}</Context.Provider>;
}

export function useGoalTarget() {
  const value = useContext(Context);
  if (!value) throw new Error('GoalTargetProvider missing');
  return value;
}
