'use strict';

// Never let the application or its transcript discovery read the developer's home.
const { dir } = require('./_test-data-dir');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
process.env.HOME = process.env.USERPROFILE = dir;
process.env.CODEX_HOME = path.join(dir, '.codex');
process.env.CWM_PASSWORD = randomUUID();
const { app } = require('../src/web/server');
const store = require('../src/state/store').getStore();

async function start() {
  await require('../src/providers').initRegistry(store);
  const server = app.listen(0, '127.0.0.1');
  await require('node:events').once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port;
  let token;
  async function api(route, body, method = body === undefined ? 'GET' : 'POST') {
    const response = await fetch(url + '/api/' + route, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (token || '') },
      body: JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() };
  }
  token = (await api('auth/login', { password: process.env.CWM_PASSWORD })).data.token;
  return { url, api, close: () => { server.close(); server.closeAllConnections(); } };
}

module.exports = { start, store, dir };
