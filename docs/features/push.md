# Push notifications

> Status: built. Notifications to the users' browsers and phones, from SQL or code, as background jobs. By the standard of the browsers, Web Push: no account with Google or Apple.

See also: [jobs.md](jobs.md) · [email.md](email.md) · [realtime.md](realtime.md) · [configuration.md](../get-started/configuration.md)

A user who closed your app gets a notification on their phone or computer. When they are in the app, [realtime](realtime.md) reaches them already.

## Set it up

**1. The keys.** They say to the browsers that a notification comes from you. Make them once, and keep them:

```bash
npm install @unobase/push web-push
npx web-push generate-vapid-keys
```

```yaml
# unobase/unobase.yaml
push:
  public-key: BNx…
  private-key: ${PUSH_PRIVATE_KEY}
  contact: mailto:admin@example.com
```

`contact` is for the browsers' push services, if something is wrong with what you send. Without keys, the backend starts and no device can ask for notifications.

**2. The backend.** `push()` in its features, after `auth()` and `jobs()`:

```ts
import { push } from '@unobase/push';

const ub = await mountUnobase(app, { features: [auth(), rpc(), jobs(), push()] });
```

**3. The service worker.** It shows the notification, when your app is closed too. It is a file of your app, at its root:

```js
// public/sw.js
self.addEventListener('push', (event) => event.waitUntil(show(event.data.json())));

async function show({ title, body, url, tag, check }) {
  // It may have waited until the browser was open: is it still for the user who is logged in here?
  const theirs = await fetch(check).then((response) => response.ok, () => false);
  if (theirs) return self.registration.showNotification(title, { body, tag, data: { url } });
  // Browsers want something shown each time.
  return self.registration.showNotification('You have a notification', { body: 'Open the app to see it.', tag: 'hidden' });
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(self.clients.openWindow(event.notification.data?.url ?? '/'));
});
```

Add your icon there (`icon: '/icon.png'`), or sentences of your own for a `url` you know. Keep the two others:

- **`check`**: an address of your backend. A push service keeps a notification for a phone that is off, up to four weeks. Meanwhile the user may have logged out, or lent the computer to someone else: the backend answers 404 then, and the notification's words must not be shown. No answer: the same.
- **`tag`**: this notification's own. If it comes twice (the push service took it, and its answer was lost), the browser shows it once.

If your app has another address than your backend, it is in [`cors-origins`](../get-started/configuration.md#every-setting) or it is `frontend.url`, as for the rest of the app.

**4. The app.** The user says yes once per device, from a click:

```ts
await navigator.serviceWorker.register('/sw.js');
const registration = await navigator.serviceWorker.ready;

button.onclick = async () => {
  const on = await client.push.subscribe(registration);
  button.textContent = on ? 'Notifications are on' : 'Your browser does not allow them';
};

// Call it after each login, and when the app starts with a user logged in: a login is a new session, and the browser may
// have changed its address.
async function keepNotifications() {
  if (globalThis.Notification?.permission === 'granted') await client.push.subscribe(registration);
}
```

`client.push.unsubscribe(registration)` stops them on this device.

## Sending

From SQL, with the change: nothing is sent if the transaction rolls back.

```sql
PERFORM ub.send_push(project.owner_id, 'Your project is ready', url => '/projects/' || project.id);
```

From Node, in or out of a transaction:

```ts
await ub.sendPush(user.id, 'New message', 'Ada: see you at 5', '/chats/42');
```

| Argument | Meaning |
|---|---|
| `user_id` | Who gets it, on each of their devices |
| `title` | The first line |
| `body` | The text. Optional |
| `url` | The page a click opens: a path of your app. Optional |

The title, body and URL have 3000 bytes together. Anyone near the phone can read it on a locked screen: say "You have a new message" for what is private.

**It returns the number of devices.** 0: nobody will see it, and an email can say it instead. It is 0 for everyone when the backend has no keys:

```sql
IF ub.send_push(order_owner, 'Your order is on its way') = 0 THEN
    PERFORM ub.send_email_to_user(order_owner, 'Your order is on its way', 'It arrives tomorrow.');
END IF;
```

As with the emails, call it from your own functions: an exposed function that sends any text to any user would be open to everyone who can call it.

## Who gets what

- **A device belongs to a session.** A logout, a session revoked, a user banned or deleted: nothing more goes there, even what was about to be sent. With another user on the same browser, it gets theirs only. What the push service had already is checked by the service worker, before it is shown.
- **Each device has its own job**, of kind `send_push`. If one fails, it is tried again without sending twice to the others. What a push service has accepted isn't sent again. A device that is gone (the app removed, the permission taken back) is forgotten.
- **The newest 20 devices** of a user.
- **The push services can't read it:** it is encrypted for the device.
- **What failed** is in the failed jobs with the service's answer, as for [every job](jobs.md).

With [an external login server](../auth/external-auth.md), its back-channel logout stops the devices of the session. If yours has none, call `client.push.unsubscribe(registration)` before the logout.

**Other keys** make the devices of the old ones useless: `ub.send_push()` doesn't count them, and each gets notifications again once the app has started there, with the code above.

**To turn it off,** take the keys out of `unobase.yaml` and start the backend again, then remove `push()`: it is `push()` that tells the database, when it starts.

## Where it works

| | |
|---|---|
| Chrome, Edge, Firefox, Safari, on computers | Yes |
| Android, in the browser | Yes |
| iPhone and iPad, from iOS 16.4 | Once the user has added your app to the home screen; it needs a [web app manifest](https://developer.mozilla.org/docs/Web/Progressive_web_apps/Manifest). In a tab, `subscribe` answers `false` |
| Native apps (App Store, Google Play) | No: they need Apple's and Google's own services. Call them from a [job](jobs.md) of yours |

It needs HTTPS, or `localhost`. There it works for real: the notification goes through the browser's push service, so with an internet connection.

The backend calls the address that the browser gives, so it accepts only those of Chrome's, Edge's, Firefox's and Safari's push services. For a browser with another one: `push({ services: ['push.example.com'] })`. One you take off the list gets nothing more: its devices are forgotten when the backend starts.
