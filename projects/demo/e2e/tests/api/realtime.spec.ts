import { expect, test } from '@playwright/test';
import { anonymousClient, baseURL, signup } from '../helpers';

/**
 * GET /realtime/events (docs/realtime.md) through the same entry point as the app (nginx in Docker): the answers
 * before the stream starts, checked against the spec, and the raw stream. The TypeScript client's realtime API is
 * tested in tests/client/realtime.spec.ts.
 */

test('not logged in: 401', async () => {
  const anon = await anonymousClient();
  expect((await anon.get('/realtime/events')).status()).toBe(401);
  await anon.dispose();
});

test('malformed or forbidden channels: 400 invalid_channel, 403 channel_forbidden', async () => {
  const alice = await signup();
  const bob = await signup();
  const project = await (
    await alice.api.post('/rpc/create_project', {
      data: { project_name: 'Mine' },
    })
  ).json();

  const invalid = await bob.api.get('/realtime/events?channels=bad%20channel');
  expect(invalid.status()).toBe(400);
  expect((await invalid.json()).error).toBe('invalid_channel');

  for (const channels of [
    `project:${project.id}`,
    'user:someone',
    'room:general',
  ]) {
    const forbidden = await bob.api.get(
      `/realtime/events?channels=${encodeURIComponent(channels)}`,
    );
    expect(forbidden.status(), channels).toBe(403);
    expect((await forbidden.json()).error).toBe('channel_forbidden');
  }
});

/** Reads SSE messages from a fetch response (comments skipped). */
async function* messages(
  response: Response,
): AsyncGenerator<{ event: string; id?: string; data: any }> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    buffer += decoder.decode(value, { stream: true });
    let end: number;
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const fields: Record<string, string> = {};
      for (const line of block.split('\n')) {
        if (line.startsWith(':')) continue;
        const colon = line.indexOf(':');
        fields[line.slice(0, colon)] = line.slice(colon + 1).replace(/^ /, '');
      }
      if (fields['data'] !== undefined) {
        yield {
          event: fields['event'] ?? 'message',
          id: fields['id'],
          data: JSON.parse(fields['data']),
        };
      }
    }
  }
}

test('the stream: ready, then each event as it is committed, not buffered by the proxy', async () => {
  const alice = await signup();
  const abort = new AbortController();
  const response = await fetch(`${baseURL()}/realtime/events?channels=user`, {
    headers: {
      Authorization: `Bearer ${alice.token}`,
      Accept: 'text/event-stream',
    },
    signal: abort.signal,
  });
  try {
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(/^text\/event-stream/);
    const stream = messages(response);

    const ready = (await stream.next()).value!;
    expect(ready.event).toBe('ready');
    expect(ready.data).toEqual({ channels: ['user'] });

    const project = await (
      await alice.api.post('/rpc/create_project', {
        data: { project_name: 'Live' },
      })
    ).json();
    // Within a few seconds: a buffering proxy would hold it until the stream ends.
    const event = await Promise.race([
      stream.next().then((r) => r.value!),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('no event within 5 s')), 5000),
      ),
    ]);
    expect(event.event).toBe('event');
    expect(event.data).toEqual({
      channel: 'user',
      event: 'project_created',
      payload: { id: project.id },
    });
    expect(event.id).toMatch(/^\d+-\d+-\d+$/);
  } finally {
    abort.abort();
  }
});
