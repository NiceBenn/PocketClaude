'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { dir, store } = require('./_fixture-server');
const { deleteWorkspace, deletionPreview } = require('../src/core/workspace-manager');
const { Scheduler } = require('../src/web/scheduler');

test('project removal requires current confirmation, archives docs and cancels timers', t => {
  const ws = store.createWorkspace({ name: 'Project' });
  const session = store.createSession({ workspaceId: ws.id, name: 'Terminal' });
  store.addWorkspaceNote(ws.id, 'Keep this note');
  const archives = path.join(dir, 'deleted-projects');
  const live = { alive: true, pid: 1 };
  const ptyManager = {
    getSession: () => live,
    killSession(id) {
      assert.equal(id, session.id);
      assert.equal(fs.readdirSync(archives).length, 1);
      live.alive = false;
      return true;
    },
  };
  const scheduler = new Scheduler({ store, ptyManager });
  scheduler.start();
  t.after(() => scheduler.stop());
  scheduler.create(session.id, { command: 'scheduled', kind: 'once', delayMs: 60000 });
  const remove = confirm => deleteWorkspace(ws.id, confirm, ptyManager);
  assert.throws(() => remove(), { status: 409 });
  const stale = deletionPreview(ws.id, ptyManager);
  live.pid++;
  assert.throws(() => remove(stale.confirmation), { status: 409 });
  assert(live.alive);
  assert(!fs.existsSync(archives));
  assert(remove(deletionPreview(ws.id, ptyManager).confirmation));
  assert(!live.alive);
  assert.equal(store.getWorkspace(ws.id), null);
  assert.equal(store.getSession(session.id), null);
  assert.equal(scheduler.listActive(session.id).length, 0);
  const [file] = fs.readdirSync(archives);
  store.restoreWorkspace(file);
  assert.match(store.getWorkspaceDocs(ws.id).raw, /Keep this note/);
  assert.equal(store.getSession(session.id).status, 'stopped');
  assert.equal(store.getSession(session.id).pid, null);
  assert.throws(() => store.restoreWorkspace(file), /already exists/);
});

test('failed backup leaves the project and its terminal untouched', () => {
  const ws = store.createWorkspace({ name: 'Do not close' });
  store.createSession({ workspaceId: ws.id, name: 'demo' });
  const blocked = path.join(dir, 'deleted-projects');
  const moved = blocked + '-old';
  if (fs.existsSync(blocked)) fs.renameSync(blocked, moved);
  fs.writeFileSync(blocked, 'not a folder');
  let stopped = false;
  try {
    assert.throws(() => store.deleteWorkspace(ws.id, () => { stopped = true; }));
    assert.equal(stopped, false);
    assert(store.getWorkspace(ws.id));
  } finally {
    fs.unlinkSync(blocked);
    if (fs.existsSync(moved)) fs.renameSync(moved, blocked);
  }
});
