// Web Storage is browser-only: NSH's VM and the desktop hosts have none, and a
// browser may deny it. Callers treat null as unavailable and keep their own
// fallbacks.

export type WebStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

type StorageHost = {
  localStorage?: WebStorage;
  sessionStorage?: WebStorage;
};

/** The browser's localStorage, or null where the host has none or refuses it. */
export function browserLocalStorage(): WebStorage | null {
  try {
    const store = (globalThis as StorageHost).localStorage;
    return store && typeof store.getItem === "function" ? store : null;
  } catch {
    return null;
  }
}

/**
 * The browser's per-tab sessionStorage, or null where the host has none.
 * Looking it up may still throw in a browser that refuses storage, so the
 * caller's existing fallback handles that as before.
 */
export function browserSessionStorage(): WebStorage | null {
  return (globalThis as StorageHost).sessionStorage ?? null;
}
