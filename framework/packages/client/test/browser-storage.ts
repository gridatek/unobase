/** Where external mode's tokens are, for an app whose backend is https://api.example.com. */
export const SAVED_TOKENS = 'unobase.external.tokens https://api.example.com';

/**
 * A new, empty `localStorage`, that tells the page's tabs of its changes as a browser does: a moment later when `late`,
 * at `tell()`.
 */
export function browserStorage(): { late: boolean; tell(): void } {
  const items = new Map<string, string>();
  const listeners: ((event: object) => void)[] = [];
  const waiting: string[] = [];
  const events = {
    late: false,
    tell() {
      for (const key of waiting.splice(0)) for (const listener of listeners) listener({ key, storageArea: localStorage });
    },
  };
  const changed = (key: string) => {
    waiting.push(key);
    if (!events.late) events.tell();
  };
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => {
        items.set(key, value);
        changed(key);
      },
      removeItem: (key: string) => {
        if (items.delete(key)) changed(key);
      },
    },
  });
  Object.assign(globalThis, {
    addEventListener: (type: string, listener: (event: object) => void) => {
      if (type === 'storage') listeners.push(listener);
    },
  });
  return events;
}
