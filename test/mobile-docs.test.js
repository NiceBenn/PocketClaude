'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { start, store, dir } = require('./_fixture-server');

test('mobile edits round-trip, preserve neighboring markdown, and retain web toggles', async t => {
  const { api, close } = await start();
  t.after(close);
  const workspaceId = store.createWorkspace({ name: 'Docs' }).id;
  const docs = 'workspaces/' + workspaceId + '/docs';
  for (const section of ['notes', 'tasks', 'goals', 'roadmap', 'rules']) {
    const route = docs + '/' + section;
    assert.equal((await api(route, { text: 'draft' })).status, 201);
    const edit = { text: 'revised' };
    if (section === 'tasks' || section === 'goals') edit.done = true;
    if (section === 'roadmap') edit.status = 'active';
    assert.equal((await api(route + '/0', edit, 'PUT')).status, 200);
    const item = (await api(docs)).data[section][0];
    for (const key of Object.keys(edit)) assert.equal(item[key], edit[key]);
  }
  await api(docs + '/goals/0', undefined, 'PUT');
  assert.equal((await api(docs)).data.goals[0].done, false);
  const raw = (await api(docs)).data.raw + '\n## Extra\nKeep me.\n';
  await api(docs, { content: raw }, 'PUT');
  await api(docs + '/notes/0', { text: 'new text' }, 'PUT');
  assert.match((await api(docs)).data.raw, /## Extra\nKeep me/);

  const { data } = await api('sessions', { name: 'Mobile', command: 'codex', workingDir: dir, workspaceId });
  assert.equal(data.session.provider, 'codex');
});
