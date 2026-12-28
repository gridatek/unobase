import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createClient } from '../dist/index.js';

test('GET keeps omitted arguments and empty lists distinct, and refuses values it would change', async () => {
  const calls: string[] = [];
  const client = createClient({
    fetch: async (url) => {
      calls.push(String(url));
      return Response.json([]);
    },
  });
  const get = (tags: unknown) => client.rpc('search', { tags }, { method: 'GET' });
  await get(undefined);
  await get([]);
  await get(['', 'x']);
  for (const tags of [null, [''], ['x', null]]) await assert.rejects(get(tags), /tags.*QUERY or POST/);
  assert.deepEqual(calls, ['/api/rpc/search', '/api/rpc/search?tags=', '/api/rpc/search?tags=&tags=x']);
});
