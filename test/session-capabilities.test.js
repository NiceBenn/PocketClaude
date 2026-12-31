'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { start, dir, store } = require('./_fixture-server');
const { backfillResumeSessionIds } = require('../src/web/server');
const { PtySessionManager } = require('../src/web/pty-manager');

test('session identity is not guessed from directory or changed by reading costs', async t => {
  const { api, close } = await start();
  t.after(close);
  const folder = path.join(dir, '.claude', 'projects', dir.replace(/[^a-zA-Z0-9]/g, '-'));
  fs.mkdirSync(folder, { recursive: true });
  const transcript = id => fs.writeFileSync(path.join(folder, id + '.jsonl'), JSON.stringify({
    type: 'assistant', cwd: dir, timestamp: new Date().toISOString(),
    message: { id: 'msg', model: 'claude-opus-4-6', usage: { input_tokens: 100000 } },
  }));
  transcript('old');
  transcript('latest');
  const workspaceId = store.createWorkspace({ name: 'sessions' }).id;
  const create = name => store.createSession({ name, workspaceId, workingDir: dir });
  const a = create('A');
  const b = create('B');
  backfillResumeSessionIds();
  assert.equal(a.resumeSessionId, null);
  assert.equal(b.resumeSessionId, null);
  assert.equal((await api('sessions/' + a.id + '/cost')).data.messageCount, 0);
  assert.equal(a.resumeSessionId, null);

  const pty = new PtySessionManager();
  const commands = [];
  const spawn = (_shell, args) => {
    commands.push(args.join(' '));
    return { pid: null, onExit() {}, onData() {}, kill() {} };
  };
  for (const s of [a, b]) {
    pty.spawnStoredSession(s, { _ptySpawnForTesting: spawn });
    assert(commands.at(-1).includes('--session-id ' + s.id));
  }
  t.after(() => pty.destroyAll());
  transcript(b.id);
  backfillResumeSessionIds();
  assert.equal(b.resumeSessionId, b.id);
  assert.equal(a.resumeSessionId, null);

  const other = (await api('sessions', {
    name: 'Codex', workspaceId, provider: 'codex', resumeSessionId: 'other',
  })).data.session;
  assert.equal(other.command, 'codex');
  store.updateSession(other.id, { status: 'idle' });
  const batch = await api('cost/batch');
  assert.equal(batch.status, 200);
  assert.equal(batch.data.costs[b.id].cost, 3.6);
  assert.deepEqual(batch.data.unsupportedSessionIds, [other.id]);
  const single = await api('sessions/' + other.id + '/cost');
  assert.equal(single.data.supported, false);
  assert.equal(single.data.cost, null);
  const workspace = await api('workspaces/' + workspaceId + '/cost');
  assert.equal(workspace.data.sessionsWithData, 1);
  assert.equal((await api('quota-overview')).data.summary.totalSessions, 1);
  assert.equal((await api('conflicts')).data.uncheckedSessions, 1);
  for (const action of ['start', 'stop', 'restart']) {
    const missing = await api('sessions/nonexistent/' + action, {});
    assert.equal(missing.status, 404);
    assert.equal(missing.data.success, false);
  }
});
