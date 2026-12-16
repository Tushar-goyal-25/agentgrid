import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { changes, message, toPhone } from '../src/notify.js';

test('changes: needs you, done after working, and failed; nothing on the first look', () => {
  const before = new Map();
  assert.deepEqual(changes(before, [{ id: 'a', name: 'A', status: 'working' }, { id: 'b', name: 'B', status: 'done' }]), []);
  const ev = changes(before, [
    { id: 'a', name: 'A', status: 'done' },
    { id: 'b', name: 'B', status: 'waiting', label: 'needs you: approve a command' },
    { id: 'c', name: 'C', status: 'waiting' }, // new: no event
  ]);
  assert.deepEqual(ev.map((e) => `${e.id}:${e.kind}`), ['a:done', 'b:waiting']);
  assert.equal(message(ev[1]).title, 'B needs you');
  assert.equal(message(ev[1]).body, 'needs you: approve a command');
  assert.deepEqual(changes(before, [{ id: 'a', name: 'A', status: 'done' }]), [], 'no repeat');
  assert.deepEqual(changes(before, [{ id: 'a', name: 'A', status: 'failed' }]).map((e) => e.kind), ['failed']);
});

test('toPhone posts to the ntfy topic with a title', async () => {
  let got;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d)).on('end', () => {
      got = { url: req.url, title: req.headers.title, priority: req.headers.priority, body };
      res.end('{}');
    });
  });
  await new Promise((r) => server.listen(0, r));
  const ok = await toPhone({ server: `http://127.0.0.1:${server.address().port}/`, topic: 'agentgrid-xyz' }, { title: 'shop needs you', body: 'approve it', kind: 'waiting' });
  server.close();
  assert.equal(ok, true);
  assert.deepEqual(got, { url: '/agentgrid-xyz', title: 'shop needs you', priority: 'high', body: 'approve it' });
});
