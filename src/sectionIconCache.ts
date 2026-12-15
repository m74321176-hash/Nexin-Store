const ICON_CACHE_NAME = 'nexin-section-icons-v1';
const IDB_NAME = 'nexin-asset-cache';
const IDB_VERSION = 1;
const IDB_STORE_NAME = 'section_icons';

const memoryObjectUrls = new Map<string, string>();
const decodedImages = new Map<string, HTMLImageElement>();
const decodedUrls = new Set<string>();
const inFlightLoads = new Map<string, Promise<string>>();

let sharedCachePromise: Promise<Cache | null> | null = null;

function toAbsoluteUrl(assetUrl: string): string {
  if (typeof window === 'undefined') return assetUrl;
  try {
    return new URL(assetUrl, window.location.href).href;
  } catch {
    return assetUrl;
  }
}

function warmDecodedImage(assetUrl: string, resolvedUrl: string): void {
  if (typeof Image === 'undefined') return;
  if (decodedImages.has(assetUrl)) return;
  const img = new Image();
  img.decoding = 'async';
  img.onload = () => {
    decodedUrls.add(assetUrl);
    decodedUrls.add(resolvedUrl);
  };
  img.src = resolvedUrl;
  decodedImages.set(assetUrl, img);
  if (typeof img.decode === 'function') {
    img
      .decode()
      .then(() => {
        decodedUrls.add(assetUrl);
        decodedUrls.add(resolvedUrl);
      })
      .catch(() => {
        // Ignore decode rejection for browsers that decode lazily on paint
      });
  }
}

function registerMemoryObjectUrl(assetUrl: string, blob: Blob): string {
  const existing = memoryObjectUrls.get(assetUrl);
  if (existing) {
    return existing;
  }
  const objectUrl = URL.createObjectURL(blob);
  memoryObjectUrls.set(assetUrl, objectUrl);
  warmDecodedImage(assetUrl, objectUrl);
  return objectUrl;
}

function openCacheStorage(): Promise<Cache | null> {
  if (typeof window === 'undefined' || !('caches' in window)) {
    return Promise.resolve(null);
  }
  if (!sharedCachePromise) {
    sharedCachePromise = window.caches.open(ICON_CACHE_NAME).catch(() => null);
  }
  return sharedCachePromise;
}

function openIconIdb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const request = window.indexedDB.open(IDB_NAME, IDB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(IDB_STORE_NAME)) {
          db.createObjectStore(IDB_STORE_NAME, {keyPath: 'url'});
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function readBlobFromIdb(absUrl: string): Promise<Blob | null> {
  const db = await openIconIdb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE_NAME, 'readonly');
      const store = tx.objectStore(IDB_STORE_NAME);
      const req = store.get(absUrl);
      req.onsuccess = () => {
        const record = req.result as {url: string; blob?: Blob} | undefined;
        resolve(record?.blob instanceof Blob ? record.blob : null);
      };
      req.onerror = () => resolve(null);
      tx.oncomplete = () => db.close();
      tx.onabort = () => db.close();
    } catch {
      db.close();
      resolve(null);
    }
  });
}

async function writeBlobToIdb(absUrl: string, blob: Blob): Promise<void> {
  const db = await openIconIdb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE_NAME, 'readwrite');
      const store = tx.objectStore(IDB_STORE_NAME);
      store.put({url: absUrl, blob, cachedAt: Date.now()});
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
      tx.onabort = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

async function deleteFromIdb(absUrl: string): Promise<void> {
  const db = await openIconIdb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE_NAME, 'readwrite');
      tx.objectStore(IDB_STORE_NAME).delete(absUrl);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

async function pruneStaleCacheEntries(validAbsUrls: Set<string>): Promise<void> {
  const cache = await openCacheStorage();
  if (cache) {
    try {
      const keys = await cache.keys();
      await Promise.all(
        keys
          .filter((req) => !validAbsUrls.has(req.url))
          .map((req) => cache.delete(req)),
      );
    } catch {
      // Ignore cleanup errors
    }
  }

  const db = await openIconIdb();
  if (db) {
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE_NAME, 'readwrite');
        const store = tx.objectStore(IDB_STORE_NAME);
        const keysReq = store.getAllKeys();
        keysReq.onsuccess = () => {
          const keys = keysReq.result;
          for (const key of keys) {
            if (typeof key === 'string' && !validAbsUrls.has(key)) {
              store.delete(key);
            }
          }
        };
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => {
          db.close();
          resolve();
        };
      } catch {
        db.close();
        resolve();
      }
    });
  }
}

async function loadAndCacheIcon(assetUrl: string): Promise<string> {
  const cachedInMemory = memoryObjectUrls.get(assetUrl);
  if (cachedInMemory) {
    return cachedInMemory;
  }

  if (typeof window === 'undefined') {
    return assetUrl;
  }

  const absUrl = toAbsoluteUrl(assetUrl);

  // 1. Try persistent Cache API first
  const cache = await openCacheStorage();
  if (cache) {
    try {
      const matched = await cache.match(absUrl);
      if (matched) {
        const blob = await matched.blob();
        if (blob.size > 0) {
          return registerMemoryObjectUrl(assetUrl, blob);
        }
      }
    } catch {
      // Continue to IndexedDB / network fallback
    }
  } else {
    // 2. Fallback to IndexedDB when Cache API is unavailable
    const idbBlob = await readBlobFromIdb(absUrl);
    if (idbBlob && idbBlob.size > 0) {
      return registerMemoryObjectUrl(assetUrl, idbBlob);
    }
  }

  // 3. First visit or cache miss: fetch and persist in browser storage
  try {
    const response = await fetch(absUrl, {
      credentials: 'same-origin',
      cache: 'force-cache',
    });
    if (!response.ok) {
      return assetUrl;
    }

    const responseClone = response.clone();
    const blob = await response.blob();
    if (blob.size === 0) {
      return assetUrl;
    }

    if (cache) {
      await cache.put(absUrl, responseClone).catch(() => {});
    } else {
      await writeBlobToIdb(absUrl, blob).catch(() => {});
    }

    return registerMemoryObjectUrl(assetUrl, blob);
  } catch {
    return assetUrl;
  }
}

export function getCachedSectionIconUrl(assetUrl: string): string {
  return memoryObjectUrls.get(assetUrl) ?? assetUrl;
}

export function isSectionIconDecoded(url: string): boolean {
  return decodedUrls.has(url);
}

export function markSectionIconDecoded(url: string): void {
  decodedUrls.add(url);
}

export function invalidateCachedSectionIcon(assetUrl: string): void {
  const existing = memoryObjectUrls.get(assetUrl);
  if (existing && existing.startsWith('blob:')) {
    URL.revokeObjectURL(existing);
    decodedUrls.delete(existing);
  }
  memoryObjectUrls.delete(assetUrl);
  decodedImages.delete(assetUrl);
  decodedUrls.delete(assetUrl);

  if (typeof window === 'undefined') return;
  const absUrl = toAbsoluteUrl(assetUrl);
  void openCacheStorage().then((cache) => {
    if (cache) {
      void cache.delete(absUrl).catch(() => {});
    }
  });
  void deleteFromIdb(absUrl).catch(() => {});
}

export async function preloadSectionIcons(
  assetUrls: readonly string[],
  onBatchUpdate?: (updates: Record<string, string>) => void,
): Promise<Record<string, string>> {
  const uniqueUrls = Array.from(new Set(assetUrls.filter(Boolean)));
  const result: Record<string, string> = {};
  let pendingBatch: Record<string, string> = {};
  let flushScheduled = false;

  const flushBatch = () => {
    flushScheduled = false;
    if (!onBatchUpdate || Object.keys(pendingBatch).length === 0) return;
    const toEmit = pendingBatch;
    pendingBatch = {};
    onBatchUpdate(toEmit);
  };

  await Promise.all(
    uniqueUrls.map(async (assetUrl) => {
      let promise = inFlightLoads.get(assetUrl);
      if (!promise) {
        promise = loadAndCacheIcon(assetUrl).finally(() => {
          inFlightLoads.delete(assetUrl);
        });
        inFlightLoads.set(assetUrl, promise);
      }

      const resolvedUrl = await promise;
      result[assetUrl] = resolvedUrl;

      if (onBatchUpdate) {
        pendingBatch[assetUrl] = resolvedUrl;
        if (!flushScheduled) {
          flushScheduled = true;
          queueMicrotask(flushBatch);
        }
      }
    }),
  );

  flushBatch();

  if (typeof window !== 'undefined' && uniqueUrls.length > 0) {
    const validAbsUrls = new Set(uniqueUrls.map(toAbsoluteUrl));
    void pruneStaleCacheEntries(validAbsUrls);
  }

  return result;
}
