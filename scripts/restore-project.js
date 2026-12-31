#!/usr/bin/env node
'use strict';

const file = process.argv[2];
if (!file) {
  console.error('Usage: node scripts/restore-project.js <archive filename>');
  process.exitCode = 1;
} else {
  const store = require('../src/state/store').getStore();
  try {
    const workspace = store.restoreWorkspace(file);
    console.log('Restored ' + workspace.name + '. Sessions are stopped and schedules stay cancelled.');
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  } finally {
    store.destroy();
  }
}
