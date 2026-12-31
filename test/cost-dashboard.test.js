'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
process.env.TZ = 'Asia/Shanghai';
const { start, store, dir } = require('./_fixture-server');
const { runPrecompute, buildDashboard, TOKEN_PRICING } = require('../src/web/cost-precompute');
const folder = path.join(dir, '.claude', 'projects', '-example');
fs.mkdirSync(folder, { recursive: true });
const model = 'claude-opus-4-6';
function turn(id, date, input, output = 0) {
  return {
    type: 'assistant', timestamp: date.toISOString(), cwd: '/sample/project',
    message: { id, model, usage: { input_tokens: input, output_tokens: output } },
  };
}
function write(name, turns) {
  fs.writeFileSync(path.join(folder, name + '.jsonl'), turns.map(v => JSON.stringify(v)).join('\n'));
}

test('date boundaries, session rows, timeline and model totals share one period', () => {
  const now = new Date('2026-12-31T12:00:00+08:00');
  write('old-and-new', [
    turn('old', new Date('2026-11-10T09:00:00Z'), 1000000),
    turn('today', now, 100000),
  ]);
  write('monday', [turn('early', new Date('2026-12-27T17:00:00Z'), 100000)]);
  const snapshot = runPrecompute();
  for (const [period, cost, tokens] of [
    ['day', 3.6, 100000], ['week', 7.2, 200000], ['month', 7.2, 200000], ['all', 43.2, 1200000],
  ]) {
    const d = buildDashboard(snapshot, period, TOKEN_PRICING, now);
    assert.equal(d.summary.periodCost, cost);
    assert.equal(d.summary.totalTokens.input, tokens);
    assert.equal(d.byModel[0].pct, 100);
    assert.equal(d.byWorkspace[0].cost, cost);
    assert.equal(d.timeline.reduce((sum, row) => sum + row.tokens, 0), tokens);
    assert(Math.abs(d.sessions.reduce((sum, row) => sum + row.cost, 0) - cost) < 1e-6);
    if (period === 'week') assert.equal(d.sessions.find(s => s.id === 'monday').cost, 3.6);
  }
  assert.equal(buildDashboard(snapshot, 'day', TOKEN_PRICING, new Date('2027-01-01T09:00:00Z')).summary.avgCostPerMessage, null);
});

test('pricing takes effect on warm caches, snapshot refresh and compactions', async t => {
  const { api, close } = await start();
  t.after(close);
  fs.unlinkSync(path.join(folder, 'old-and-new.jsonl'));
  fs.unlinkSync(path.join(folder, 'monday.jsonl'));
  const now = new Date();
  write('one', [turn('first', now, 100000)]);
  const workspaceId = store.createWorkspace({ name: 'test prices' }).id;
  const session = store.createSession({ name: 'one', workspaceId, resumeSessionId: 'one' });
  async function check(amount) {
    for (const period of ['day', 'week', 'month', 'all']) {
      const { data } = await api('cost/dashboard?period=' + period);
      assert.equal(data.summary.periodCost, amount);
      assert.equal(data.summary.avgCostPerMessage, amount);
      assert.equal(data.summary.currency, 'CNY');
      assert.equal(data.sessions[0].cost, amount);
    }
    assert.equal((await api('sessions/' + session.id + '/cost')).data.cost.total, amount);
  }
  await check(3.6);
  const pricing = { [model]: { ...TOKEN_PRICING[model], input: 72 } };
  assert.equal((await api('pricing', { pricing }, 'PUT')).status, 200);
  await check(7.2);
  assert.equal((await api('cost/recompute', {})).status, 200);
  await check(7.2);
  write('one', [turn('first', now, 100000), {
    type: 'system', subtype: 'compact_boundary', timestamp: now.toISOString(),
    compactMetadata: { preTokens: 100000, postTokens: 10000 },
  }]);
  await check(16.2);
  assert.equal((await api('cost/dashboard?period=bad')).status, 400);
  assert.equal((await api('pricing', { pricing: { [model]: { input: -1 } } }, 'PUT')).status, 400);
});
