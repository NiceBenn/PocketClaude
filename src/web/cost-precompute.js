'use strict';

const fs   = require('fs');
const path = require('path');
const os   = require('os');
const { calculateSessionCost } = require('./cost-worker');
const { getDataDir } = require('../utils/data-dir');

// ── Pricing (RMB per million tokens) ─────────────────────────────────────────
const TOKEN_PRICING = {
  'claude-opus-4-7':            { input: 108,  output: 540,   cacheWrite: 135,  cacheRead: 10.8  },
  'claude-opus-4-6':            { input: 36,   output: 180,   cacheWrite: 45,   cacheRead: 3.6   },
  'claude-opus-4-5-20251101':   { input: 36,   output: 180,   cacheWrite: 45,   cacheRead: 3.6   },
  'claude-opus-4-5':            { input: 36,   output: 180,   cacheWrite: 45,   cacheRead: 3.6   },
  'claude-sonnet-4-6':          { input: 20.5, output: 102.3, cacheWrite: 25.5, cacheRead: 2.0   },
  'claude-sonnet-4-5-20250929': { input: 20.5, output: 102.3, cacheWrite: 25.5, cacheRead: 2.0   },
  'claude-sonnet-4-5':          { input: 20.5, output: 102.3, cacheWrite: 25.5, cacheRead: 2.0   },
  'claude-haiku-4-5-20251001':  { input: 7.2,  output: 36,    cacheWrite: 9,    cacheRead: 0.72  },
  'claude-haiku-4-5':           { input: 7.2,  output: 36,    cacheWrite: 9,    cacheRead: 0.72  },
  'claude-opus-4-1-20250805':   { input: 108,  output: 540,   cacheWrite: 135,  cacheRead: 10.8  },
  'claude-opus-4-1':            { input: 108,  output: 540,   cacheWrite: 135,  cacheRead: 10.8  },
  'claude-opus-4-20250514':     { input: 108,  output: 540,   cacheWrite: 135,  cacheRead: 10.8  },
  'claude-opus-4-0':            { input: 108,  output: 540,   cacheWrite: 135,  cacheRead: 10.8  },
  'claude-sonnet-4-20250514':   { input: 20.5, output: 102.3, cacheWrite: 25.5, cacheRead: 2.0   },
  'claude-sonnet-4-0':          { input: 20.5, output: 102.3, cacheWrite: 25.5, cacheRead: 2.0   },
  'claude-3-7-sonnet-20250219': { input: 20.5, output: 102.3, cacheWrite: 25.5, cacheRead: 2.0   },
  'claude-3-5-haiku-20241022':  { input: 5.76, output: 28.8,  cacheWrite: 7.2,  cacheRead: 0.576 },
  'claude-3-haiku-20240307':    { input: 1.8,  output: 9,     cacheWrite: 2.16, cacheRead: 0.216 },
};
const DEFAULT_PRICING = { input: 20.5, output: 102.3, cacheWrite: 25.5, cacheRead: 2.0 };

const SNAPSHOT_PATH = path.join(getDataDir(), 'costs-snapshot.json');

function readJsonlMeta(jsonlPath) {
  try {
    const fd = fs.openSync(jsonlPath, 'r');
    const buf = Buffer.alloc(16384);
    const n = fs.readSync(fd, buf, 0, 16384, 0);
    fs.closeSync(fd);
    let cwd = null, slug = null;
    for (const line of buf.slice(0, n).toString('utf-8').split('\n')) {
      try {
        const e = JSON.parse(line);
        if (e.cwd && !cwd) cwd = e.cwd;
        if (e.aiTitle && !slug) slug = e.aiTitle;
        if (cwd && slug) break;
      } catch (_) {}
    }
    return { cwd, slug };
  } catch (_) {}
  return { cwd: null, slug: null };
}

// Persist usage, not prices. A rate change applies to every period without
// reparsing transcripts. The cost worker serializes snapshot refreshes.
const columns = ['input', 'output', 'cacheWrite', 'cacheRead'];
const emptyTokens = () => ({ input: 0, output: 0, cacheWrite: 0, cacheRead: 0 });
const pad = n => String(n).padStart(2, '0');
const dateKey = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const round = n => Math.round(n * 1e6) / 1e6;

function readUsage(filename) {
  const { cwd, slug } = readJsonlMeta(filename);
  const { turnCosts, compactionEvents } = calculateSessionCost(filename, TOKEN_PRICING, DEFAULT_PRICING);
  const buckets = new Map();
  function add(turn, isMessage) {
    const d = new Date(turn.ts);
    if (!Number.isFinite(d.getTime())) return;
    const hour = dateKey(d) + 'T' + pad(d.getHours());
    const key = hour + '/' + turn.model;
    if (!buckets.has(key)) buckets.set(key, {
      hour, model: turn.model, messages: 0, ...emptyTokens(), latencies: [],
      first: d.getTime(), last: d.getTime(),
    });
    const b = buckets.get(key);
    b.first = Math.min(b.first, d.getTime());
    b.last = Math.max(b.last, d.getTime());
    if (isMessage) b.messages++;
    if (turn.latencyMs != null) b.latencies.push(turn.latencyMs);
    for (const col of columns) b[col] += turn[col] || 0;
  }
  for (const turn of turnCosts) add(turn, true);
  for (const ev of compactionEvents) {
    add({ ts: ev.ts, model: ev.model, input: ev.preTokens, output: ev.postTokens }, false);
  }
  return { cwd: cwd || 'unknown', slug, buckets: [...buckets.values()] };
}

function runPrecompute(force = false) {
  const root = path.join(os.homedir(), '.claude', 'projects');
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  let previous;
  if (!force) {
    try {
      const snapshot = JSON.parse(fs.readFileSync(SNAPSHOT_PATH, 'utf8'));
      if (snapshot.version === 2 && snapshot.zone === zone) previous = snapshot.files;
    } catch { /* first run or incomplete snapshot */ }
  }
  const files = {};
  let changed = !previous;
  const dirs = fs.existsSync(root) ? fs.readdirSync(root, { withFileTypes: true }) : [];
  for (const dir of dirs) {
    if (!dir.isDirectory()) continue;
    for (const name of fs.readdirSync(path.join(root, dir.name))) {
      if (!name.endsWith('.jsonl')) continue;
      const key = path.join(dir.name, name);
      const filename = path.join(root, key);
      try {
        const { mtimeMs, size } = fs.statSync(filename);
        if (size >= 500 * 1024 * 1024) continue;
        const old = previous?.[key];
        if (old && old.mtimeMs === mtimeMs && old.size === size) {
          files[key] = old;
        } else {
          files[key] = { id: name.slice(0, -6), mtimeMs, size, ...readUsage(filename) };
          changed = true;
        }
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
      }
    }
  }
  const snapshot = { version: 2, zone, files };
  if (changed || Object.keys(previous).length !== Object.keys(files).length) {
    const tmp = SNAPSHOT_PATH + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(snapshot), { mode: 0o600 });
    fs.renameSync(tmp, SNAPSHOT_PATH);
  }
  return snapshot;
}

function buildDashboard({ files }, period, pricing, now = new Date()) {
  const today = dateKey(now);
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (period === 'week') start.setDate(start.getDate() - (start.getDay() + 6) % 7);
  if (period === 'month') start.setDate(1);
  const cutoff = period === 'all' ? '' : dateKey(start);
  const lastWeekStart = dateKey(new Date(start.getFullYear(), start.getMonth(), start.getDate() - 7));
  const series = new Map(), models = new Map(), workspaces = new Map();
  const sessions = [], latencies = [];
  const totalTokens = emptyTokens();
  let totalCost = 0, periodCost = 0, lastWeekCost = 0, messageCount = 0, cacheSavings = 0;

  function point(date) {
    if (!series.has(date)) series.set(date, { date, cost: 0, tokens: 0, messages: 0 });
    return series.get(date);
  }
  if (period === 'day') {
    for (let h = 0; h <= now.getHours(); h++) point(today + 'T' + pad(h));
  } else if (period !== 'all') {
    for (const d = new Date(start); d <= now; d.setDate(d.getDate() + 1)) point(dateKey(d));
  }

  for (const { id, cwd, slug, buckets } of Object.values(files)) {
    let cost = 0, messages = 0, first = Infinity, last = -Infinity;
    const perModel = new Map();
    for (const b of buckets) {
      const date = b.hour.slice(0, 10);
      if (date > today) continue;
      const price = pricing[b.model] || DEFAULT_PRICING;
      const amount = columns.reduce((sum, col) => sum + b[col] * price[col], 0) / 1e6;
      totalCost += amount;
      if (date < cutoff) {
        if (period === 'week' && date >= lastWeekStart) lastWeekCost += amount;
        continue;
      }
      const key = period === 'day' ? b.hour : period === 'all' ? date.slice(0, 7) : date;
      const bucket = point(key);
      const model = models.get(b.model) || { model: b.model, cost: 0, tokens: 0 };
      for (const col of columns) {
        totalTokens[col] += b[col];
        bucket.tokens += b[col];
        model.tokens += b[col];
      }
      bucket.cost += amount;
      bucket.messages += b.messages;
      model.cost += amount;
      models.set(b.model, model);
      perModel.set(b.model, (perModel.get(b.model) || 0) + amount);
      cacheSavings += b.cacheRead * (price.input - price.cacheRead) / 1e6;
      for (const latency of b.latencies) latencies.push(latency);
      first = Math.min(first, b.first);
      last = Math.max(last, b.last);
      messages += b.messages;
      cost += amount;
    }
    if (!perModel.size) continue;
    messageCount += messages;
    periodCost += cost;
    const label = cwd.split(/[\\/]/).slice(-2).join('/');
    const workspace = workspaces.get(cwd) || { id: cwd, name: label, cost: 0, sessionCount: 0 };
    workspace.cost += cost;
    workspace.sessionCount++;
    workspaces.set(cwd, workspace);
    const model = [...perModel].sort((a, b) => b[1] - a[1])[0][0];
    sessions.push({
      id, name: slug || id, workspaceId: cwd, workspaceName: label,
      cost: round(cost), messageCount: messages, model,
      firstMessage: new Date(first).toISOString(), lastActive: new Date(last).toISOString(),
      provider: 'claude', // gsd:provider-literal-allowed
    });
  }

  const byCost = (a, b) => b.cost - a.cost;
  const breakdown = map => [...map.values()].sort(byCost).map(row => ({
    ...row, pct: periodCost ? round(row.cost * 100 / periodCost) : 0, cost: round(row.cost),
  }));
  latencies.sort((a, b) => a - b);
  const monthlyBudget = 2000;
  return {
    period,
    summary: {
      currency: 'CNY', totalCost: round(totalCost), totalTokens, periodCost: round(periodCost),
      periodLabel: { day: 'Today', week: 'This week', month: 'This month', all: 'All time' }[period],
      messageCount, avgCostPerMessage: messageCount ? periodCost / messageCount : null,
      cacheSavings: round(cacheSavings), p90SampleCount: latencies.length,
      p90LatencyMs: latencies[Math.floor(latencies.length * 0.9)] ?? null,
      lastWeekCost: round(lastWeekCost),
      wowChange: lastWeekCost ? round(100 * (periodCost - lastWeekCost) / lastWeekCost) : null,
      monthlyBudget, burnRate: period === 'month' ? round(periodCost * 100 / monthlyBudget) : null,
    },
    timeline: [...series.values()].sort((a, b) => a.date.localeCompare(b.date))
      .map(row => ({ ...row, cost: round(row.cost) })),
    byModel: breakdown(models), byWorkspace: breakdown(workspaces), sessions: sessions.sort(byCost),
  };
}

module.exports = { runPrecompute, buildDashboard, SNAPSHOT_PATH, TOKEN_PRICING, DEFAULT_PRICING };

if (require.main === module) runPrecompute(true);
