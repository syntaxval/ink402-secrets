import type { Storage } from "@ink402/whisper";

const TABLE = "values";

/** Both the page and the background worker answer buyers. This lock lets only one do it at a time. */
export const ANSWER_LOCK = "ink402-whisper-answer";

/** The worker tells the page this when the test notification arrives. */
export const TEST_ARRIVED = "ink402-test-arrived";

/** Who the background worker answers for. It has no key that can spend money. */
export const BACKGROUND_WALLET = "ink402_whisper_background";
export interface BackgroundWallet {
  address: string;
  master: string;
}

/** IndexedDB, because a background worker can't use `localStorage`. */
export const whisperStorage: Storage & { remove(key: string): Promise<void> } = {
  read: async (key) => {
    let value: string | null = null;
    await withTable("readonly", (table) => {
      const request = table.get(key);
      request.onsuccess = () => {
        value = request.result ?? null;
      };
    });
    return value;
  },
  change: (key, change) =>
    withTable("readwrite", (table) => {
      const request = table.get(key);
      request.onsuccess = () => table.put(change(request.result ?? null), key);
    }),
  remove: (key) => withTable("readwrite", (table) => void table.delete(key)),
};

async function withTable(mode: IDBTransactionMode, use: (table: IDBObjectStore) => void) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("ink402-notes", 1);
    request.onupgradeneeded = () => request.result.createObjectStore(TABLE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(TABLE, mode);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
      use(transaction.objectStore(TABLE));
    });
  } finally {
    db.close();
  }
}
