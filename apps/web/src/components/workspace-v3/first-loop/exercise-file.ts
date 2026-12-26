/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// Local, disposable sample only. Never read or import this file as a business record.
import { blank, businessId, type Exercise } from './sample';

const STORE = 'samples';
async function open() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('workspace-first-loop-v1', 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onerror = () => reject(req.error);
    req.onsuccess = () => resolve(req.result);
  });
}

// Compare and write in the same transaction: two open tabs cannot replace one another's recording or decision.
export async function sampleFile(actor: string, update?: Exercise): Promise<Exercise> {
  const db = await open();
  const key = [actor, businessId];
  try {
    return await new Promise<Exercise>((resolve, reject) => {
      const tx = db.transaction(STORE, update ? 'readwrite' : 'readonly');
      const store = tx.objectStore(STORE);
      const request = store.get(key);
      let result: Exercise;
      tx.onabort = () => reject(tx.error ?? new Error('VERSION_CONFLICT'));
      tx.oncomplete = () => resolve(result);
      request.onsuccess = () => {
        result = request.result ?? blank();
        if (!update) return;
        if (result.revision !== update.revision) return tx.abort();
        result = { ...update, revision: result.revision + 1 };
        store.put(result, key);
      };
    });
  } finally {
    db.close();
  }
}
