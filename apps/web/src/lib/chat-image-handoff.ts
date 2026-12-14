/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
/*
 * The images of a first message written on the start page (Owner 2026-12-14: "对话编辑框…上传图片…加上"). The start
 * page opens the conversation with a full page load and the conversation page sends the message, so the images wait for it in this
 * browser's IndexedDB under the new session's id: ten images are up to 3.4 MB, more than sessionStorage reliably holds. The
 * conversation page reads them, and deletes them once the first message has gone out; anything an abandoned start left is deleted after
 * a day.
 */
import type { ChatImage } from './chat-image';

/** sessionStorage mark (+ session id) the start page sets when it kept images: only then does the conversation page look for them. */
export const HANDOFF_IMAGES_KEY = 'opc-runtime-images:';
const DB = 'graylum-chat-images', STORE = 'handoff', DAY_MS = 86_400_000;
type Entry = { sessionId: string; images: ChatImage[]; at: number };

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'sessionId' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await open();
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const transaction = db.transaction(STORE, mode), request = work(transaction.objectStore(STORE));
      transaction.oncomplete = () => resolve(request ? request.result : undefined);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally { db.close(); }
}

/** Keeps the images for `sessionId` (replacing any kept before) and drops entries older than a day. Throws when they cannot be kept. */
export async function keepHandoffImages(sessionId: string, images: readonly ChatImage[], now = Date.now()) {
  await run('readwrite', store => {
    const all = store.openCursor();
    all.onsuccess = () => {
      const cursor = all.result;
      if (!cursor) return;
      if ((cursor.value as Entry).at < now - DAY_MS) cursor.delete();
      cursor.continue();
    };
    store.put({ sessionId, images: [...images], at: now } satisfies Entry);
  });
}

/** The images kept for `sessionId`, [] when there are none. Throws when the store cannot be read. They stay until forgotten, so a
 * reload before the first message has gone out finds them again. */
export async function readHandoffImages(sessionId: string): Promise<ChatImage[]> {
  return (await run<Entry | undefined>('readonly', store => store.get(sessionId)))?.images ?? [];
}

/** Deletes the images kept for `sessionId` (the first message has gone out with them). */
export async function forgetHandoffImages(sessionId: string) {
  await run('readwrite', store => { store.delete(sessionId); });
}
