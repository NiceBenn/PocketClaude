'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { dir } = require('./_fixture-server');
const { checkUpdateSource } = require('../src/web/server');

test('self-update checks checkout, repository ownership and branch without fetching', async () => {
  const cwd = fs.mkdtempSync(path.join(dir, 'clone-'));
  const git = (...args) => execFileSync('git', args, { cwd });
  git('init', '-b', 'main');
  git('remote', 'add', 'origin', 'https://github.com/example/other.git');
  await assert.rejects(checkUpdateSource(cwd), /origin/);
  git('remote', 'set-url', 'origin', 'https://github.com/NiceBenn/PocketClaude.git');
  await checkUpdateSource(cwd);
  git('remote', 'set-url', 'origin', 'git@github.com:NiceBenn/PocketClaude.git');
  await checkUpdateSource(cwd);
  const nested = path.join(cwd, 'package');
  fs.mkdirSync(nested);
  await assert.rejects(checkUpdateSource(nested), /checkout/);
  git('symbolic-ref', 'HEAD', 'refs/heads/unpublished');
  await assert.rejects(checkUpdateSource(cwd), /main branch/);
});
