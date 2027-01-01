'use client';

import { useCallback, useRef, useState } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import type { createClient } from '@/lib/supabase';
import {
  buildLoginPath,
  decideUnauthorizedAction,
  readLastAutoRedirect,
  recordAutoRedirect,
  type UnauthorizedNoticeReason,
} from '@/lib/auth-recovery';
import { isSigningOut, releasePositionWarnings } from '@/lib/sign-out';

// Handles API calls rejected as unauthenticated (see decideUnauthorizedAction). Only one recovery
// runs at a time; after a redirect or a notice it stays locked for the rest of the page load.
export function useUnauthorizedRecovery(
  supabase: ReturnType<typeof createClient>,
  queryClient: QueryClient,
) {
  const [notice, setNotice] = useState<UnauthorizedNoticeReason | null>(null);
  const [relogging, setRelogging] = useState(false);
  const lockedRef = useRef(false);
  const sessionRefreshUsedRef = useRef(false);

  const handleUnauthorized = useCallback(async () => {
    if (lockedRef.current) return;
    lockedRef.current = true;

    const { data } = await supabase.auth.getUser().catch(() => ({ data: { user: null } }));
    const now = Date.now();
    const action = decideUnauthorizedAction({
      pathname: window.location.pathname,
      search: window.location.search,
      hasSession: Boolean(data.user),
      sessionRefreshUsed: sessionRefreshUsedRef.current,
      lastRedirectAt: readLastAutoRedirect(),
      now,
      // Read after the session was looked up: a sign-out started in the meantime counts.
      signingOut: isSigningOut(),
    });

    switch (action.kind) {
      case 'ignore':
        lockedRef.current = false;
        return;
      case 'refresh':
        sessionRefreshUsedRef.current = true;
        await supabase.auth.refreshSession().catch(() => undefined);
        // A workspace plan can be refused before the opening batch (or vice versa).
        // Invalidation alone reuses unfinished first reads, including their old credentials.
        if (window.location.pathname === '/app/workspace') {
          await queryClient.cancelQueries({
            type: 'active', fetchStatus: 'fetching', predicate: query => query.state.data === undefined,
          });
        }
        lockedRef.current = false;
        await queryClient.invalidateQueries({ refetchType: 'active' });
        return;
      case 'redirect':
        recordAutoRedirect(now);
        releasePositionWarnings();
        window.location.assign(action.to);
        return;
      case 'notice':
        setNotice(action.reason);
        return;
    }
  }, [queryClient, supabase]);

  const relogin = useCallback(async () => {
    setRelogging(true);
    await supabase.auth.signOut().catch(() => undefined);
    releasePositionWarnings();
    window.location.assign(buildLoginPath(window.location.pathname, window.location.search));
  }, [supabase]);

  return { notice, relogging, handleUnauthorized, relogin };
}
