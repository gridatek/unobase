import type { UnobaseClient } from './client.js';

/**
 * Notifications on this device (docs/features/push.md): `client.push`. The app has its own service worker, which shows them;
 * `registration` is its registration, `await navigator.serviceWorker.ready`.
 */
export class PushApi {
  readonly #client: Pick<UnobaseClient, 'request'>;

  constructor(client: Pick<UnobaseClient, 'request'>) {
    this.#client = client;
  }

  /**
   * This device gets the user's notifications, until their session here ends. Asks them first, if they weren't yet: from a
   * click, browsers want one. False: they said no, or this browser has none (on an iPhone, a page that isn't on the home
   * screen). Call it again after a login and when the app starts: the browser may have changed its address.
   */
  async subscribe(registration: ServiceWorkerRegistration): Promise<boolean> {
    if (typeof Notification === 'undefined' || !registration.pushManager) return false;
    if ((await Notification.requestPermission()) !== 'granted') return false;
    const { publicKey } = await this.#client.request<{ publicKey: string }>('GET', '/api/push/key');
    let subscription = await registration.pushManager.getSubscription();
    // Made with another key: the push service would refuse this backend's notifications.
    if (subscription && toBase64Url(subscription.options.applicationServerKey) !== publicKey.replace(/=+$/, '')) {
      await subscription.unsubscribe();
      subscription = null;
    }
    subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey });
    await this.#client.request('POST', '/api/push/subscription', subscription.toJSON());
    return true;
  }

  /** No more notifications on this device, though the user stays logged in. A logout does it by itself. */
  async unsubscribe(registration: ServiceWorkerRegistration): Promise<void> {
    const subscription = await registration.pushManager?.getSubscription();
    if (!subscription) return;
    await this.#client.request('DELETE', '/api/push/subscription', { endpoint: subscription.endpoint });
    await subscription.unsubscribe();
  }
}

function toBase64Url(key: ArrayBuffer | null): string {
  const bytes = key ? String.fromCharCode(...new Uint8Array(key)) : '';
  return btoa(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
