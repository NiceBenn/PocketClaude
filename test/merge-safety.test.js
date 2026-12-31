'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { start, store, dir } = require('./_fixture-server');

test('squash never consumes unrelated changes or cleans up after refusing a merge', async t => {
  const { api, close } = await start();
  t.after(close);
  const repoDir = path.join(dir, 'repo');
  const worktreePath = path.join(dir, 'task');
  fs.mkdirSync(repoDir);
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  git(repoDir, 'init', '-b', 'main');
  git(repoDir, 'config', 'user.name', 'Test');
  git(repoDir, 'config', 'user.email', 'test@example.invalid');
  git(repoDir, 'commit', '--allow-empty', '-m', 'base');
  git(repoDir, 'worktree', 'add', '-b', 'feature', worktreePath);
  fs.writeFileSync(path.join(worktreePath, 'task.txt'), 'task');
  git(worktreePath, 'add', 'task.txt');
  git(worktreePath, 'commit', '-m', 'task');
  const task = store.createWorktreeTask({ repoDir, worktreePath, branch: 'feature', description: 'test' });
  store.updateWorktreeTask(task.id, { status: 'review' });
  const merge = () => api('worktree-tasks/' + task.id + '/merge', { squash: true });

  fs.writeFileSync(path.join(repoDir, 'mine.txt'), 'draft');
  git(repoDir, 'add', 'mine.txt');
  const refused = await merge();
  assert.equal(refused.status, 409);
  assert.match(refused.data.error, /mine.txt/);
  assert.equal(git(repoDir, 'diff', '--cached', '--name-only'), 'mine.txt');
  assert.equal(task.status, 'review');
  assert(fs.existsSync(worktreePath));
  git(repoDir, 'commit', '-m', 'save my changes');
  assert.equal((await merge()).status, 200);
  assert.equal(git(repoDir, 'show', '--pretty=', '--name-only', 'HEAD'), 'task.txt');
  assert.equal(task.status, 'merged');
});
