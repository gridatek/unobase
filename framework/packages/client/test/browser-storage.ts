/** Where external mode's tokens are, for an app whose backend is https://api.example.com. */
export const SAVED_TOKENS = 'unobase.external.tokens https://api.example.com';

/** A new, empty `localStorage`, that tells the page's tabs of its changes as a browser does. */
export function browserStorage(): void {
  const items = new Map<string, string>();
  const listeners: ((event: object) => void)[] = [];
  const changed = (key: string) => {
    for (const listener of listeners) listener({ key, storageArea: localStorage });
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
}
