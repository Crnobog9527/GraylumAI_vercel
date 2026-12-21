/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useHydrated } from '@/hooks/use-hydrated';

// The studio page only exists on the staging host. Access is checked by the page and API.
export function useAvatarVideoNav() {
  return useHydrated() && window.location.origin === 'https://auth-staging.graylum.com';
}
