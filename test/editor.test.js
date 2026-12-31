'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { start, store, dir } = require('./_fixture-server');

test('file editor binds saves to the original file and preserves mode', async t => {
  const { api, close } = await start();
  t.after(close);
  const workspaceId = store.createWorkspace({ name: 'editor' }).id;
  const file = 'run.sh';
  const [a, b] = ['one', 'two'].map(name => {
    const root = path.join(dir, name);
    fs.mkdirSync(root);
    fs.writeFileSync(path.join(root, file), 'original', { mode: 0o755 });
    return root;
  });
  const session = workingDir => store.createSession({ name: 'sample', workspaceId, workingDir });
  const open = () => api('files/content?workspaceId=' + workspaceId + '&file=' + file);
  const save = (version, content) => api('files/save', { workspaceId, file, version, content });
  session(a);
  const first = (await open()).data;
  assert.equal((await save(undefined, 'bad')).status, 409);
  session(b);
  session(b);
  assert.equal((await save(first.version, 'bad')).status, 409);
  assert.equal(fs.readFileSync(path.join(b, file), 'utf8'), 'original');
  const second = (await open()).data;
  fs.writeFileSync(path.join(b, file), 'external');
  assert.equal((await save(second.version, 'bad')).status, 409);
  assert.equal(fs.readFileSync(path.join(b, file), 'utf8'), 'external');
  const big = 'x'.repeat(130 * 1024);
  const response = await save((await open()).data.version, big);
  assert.equal(response.status, 200);
  assert.equal((await open()).data.content, big);
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(b, file)).mode & 0o777, 0o755);
  assert.equal((await save(response.data.version, 'x'.repeat(5 * 1024 * 1024 + 1))).status, 413);
  const writes = await Promise.all(['one', 'two'].map(text => save(response.data.version, text)));
  assert.deepEqual(writes.map(r => r.status).sort(), [200, 409]);
});
