/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { readSessionUserIdSync } from './session-user';

const key = (user: string) => 'graylum:workspace-default:' + user;
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

// Only a request hint. Never use this to select a brand or grant access.
export function lastDefaultBusiness() {
  try {
    const user = readSessionUserIdSync();
    const id = user && localStorage.getItem(key(user));
    return id && uuid.test(id) ? id : undefined;
  } catch { return undefined; }
}

export function forgetDefaultBusiness(user: string | null) {
  try { if (user) localStorage.removeItem(key(user)); } catch { /* storage unavailable */ }
}

export function rememberDefaultBusiness(user: string, id?: string) {
  try {
    // Another tab may have changed the session while these reads were in flight.
    if (readSessionUserIdSync() !== user) return;
    if (id && uuid.test(id)) localStorage.setItem(key(user), id);
    else forgetDefaultBusiness(user);
  } catch { /* fall back to waiting for the next summary */ }
}
