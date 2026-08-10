/*
 * File  : cost-precompute.js
 * v1.0  2026-08-10 00:52:34  Update: 使用 PocketClaude 数据目录说明
 */

/**
 * Cost pre-computation script.
 *
 * Scans all ~/.claude/projects/*.jsonl, aggregates token usage and cost into
 * daily/monthly buckets, and writes ~/.pocketclaude/costs-snapshot.json.
 *
 * Run at server startup (if snapshot missing/stale) and nightly at 00:01.
 * Can also be run manually: node src/web/cost-precompute.js
 */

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

function r3(v) { return Math.round(v * 1000) / 1000; }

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

function emptyTokens() { return { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 }; }

function runPrecompute() {
  const t0 = Date.now();
  const claudeProjectsDir = path.join(os.homedir(), '.claude', 'projects');

  // ── Scan JSONL files ──────────────────────────────────────────────────────
  const fileEntries = [];
  try {
    for (const dir of fs.readdirSync(claudeProjectsDir)) {
      const dirPath = path.join(claudeProjectsDir, dir);
      try {
        if (!fs.statSync(dirPath).isDirectory()) continue;
        for (const f of fs.readdirSync(dirPath)) {
          if (!f.endsWith('.jsonl')) continue;
          const p = path.join(dirPath, f);
          try { if (fs.statSync(p).size >= 500 * 1024 * 1024) continue; } catch (_) { continue; }
          const meta = readJsonlMeta(p);
          fileEntries.push({ jsonlPath: p, sessionId: f.replace('.jsonl', ''), cwd: meta.cwd, slug: meta.slug });
        }
      } catch (_) {}
    }
  } catch (_) {}

  // ── Aggregate ─────────────────────────────────────────────────────────────
  // daily[YYYY-MM-DD] = { cost, messages, tokens, cacheSavings, latencies[] }
  const daily = {};
  // monthly[YYYY-MM]  = { cost, messages, tokens, cacheSavings }
  const monthly = {};
  const modelAgg = {};
  const sessions = [];

  for (const { jsonlPath, sessionId, cwd, slug } of fileEntries) {
    let cd;
    try { cd = calculateSessionCost(jsonlPath, TOKEN_PRICING, DEFAULT_PRICING); } catch (_) { continue; }
    if (!cd || !cd.cost || cd.cost.total === 0) continue;

    const sessionCost = cd.cost.total;
    const tok = cd.tokens || emptyTokens();

    // Model aggregation
    if (cd.modelBreakdown) {
      for (const [model, mb] of Object.entries(cd.modelBreakdown)) {
        if (!modelAgg[model]) modelAgg[model] = { cost: 0, tokens: 0 };
        modelAgg[model].cost   += mb.cost || 0;
        modelAgg[model].tokens += (mb.input || 0) + (mb.output || 0) + (mb.cacheWrite || 0) + (mb.cacheRead || 0);
      }
    }

    // Session summary
    sessions.push({
      sessionId,
      slug: slug || null,
      cwd: cwd || 'unknown',
      cost: r3(sessionCost),
      messages: cd.messageCount || 0,
      firstMessage: cd.firstMessage,
      lastMessage: cd.lastMessage,
      models: Object.keys(cd.modelBreakdown || {}),
    });

    // Cache savings multiplier for this session
    let avgInputRate = DEFAULT_PRICING.input, avgCacheReadRate = DEFAULT_PRICING.cacheRead;
    if (cd.modelBreakdown) {
      const ms = Object.keys(cd.modelBreakdown);
      if (ms.length) {
        avgInputRate     = ms.reduce((s, m) => s + (TOKEN_PRICING[m] || DEFAULT_PRICING).input,     0) / ms.length;
        avgCacheReadRate = ms.reduce((s, m) => s + (TOKEN_PRICING[m] || DEFAULT_PRICING).cacheRead, 0) / ms.length;
      }
    }

    // Attribute each turn's actual cost to its own timestamp
    const turns = cd.turnCosts && cd.turnCosts.length > 0 ? cd.turnCosts : null;
    if (turns) {
      for (const turn of turns) {
        if (!turn.ts) continue;
        const d = new Date(turn.ts);
        const ymd = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
        const ym  = ymd.slice(0, 7);
        const savings = (turn.cacheRead / 1_000_000) * (avgInputRate - avgCacheReadRate);

        if (!daily[ymd]) daily[ymd] = { cost: 0, messages: 0, tokens: emptyTokens(), cacheSavings: 0, latencies: [], modelBreakdown: {} };
        daily[ymd].cost              += turn.cost;
        daily[ymd].messages          += 1;
        daily[ymd].tokens.input      += turn.input;
        daily[ymd].tokens.output     += turn.output;
        daily[ymd].tokens.cacheWrite += turn.cacheWrite;
        daily[ymd].tokens.cacheRead  += turn.cacheRead;
        daily[ymd].cacheSavings      += savings;
        if (turn.latencyMs !== undefined) daily[ymd].latencies.push(turn.latencyMs);
        if (turn.model && turn.cost) {
          if (!daily[ymd].modelBreakdown[turn.model]) daily[ymd].modelBreakdown[turn.model] = { cost: 0, tokens: 0 };
          daily[ymd].modelBreakdown[turn.model].cost   += turn.cost;
          daily[ymd].modelBreakdown[turn.model].tokens += (turn.input || 0) + (turn.output || 0) + (turn.cacheWrite || 0) + (turn.cacheRead || 0);
        }

        if (!monthly[ym]) monthly[ym] = { cost: 0, messages: 0, tokens: emptyTokens(), cacheSavings: 0 };
        monthly[ym].cost              += turn.cost;
        monthly[ym].messages          += 1;
        monthly[ym].tokens.input      += turn.input;
        monthly[ym].tokens.output     += turn.output;
        monthly[ym].tokens.cacheWrite += turn.cacheWrite;
        monthly[ym].tokens.cacheRead  += turn.cacheRead;
        monthly[ym].cacheSavings      += savings;
      }
    } else {
      // Fallback: drop session total at lastMessage date
      const ts = cd.lastMessage || cd.firstMessage;
      if (ts) {
        const d = new Date(ts);
        const ymd = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
        const ym  = ymd.slice(0, 7);
        if (!daily[ymd]) daily[ymd] = { cost: 0, messages: 0, tokens: emptyTokens(), cacheSavings: 0, latencies: [] };
        daily[ymd].cost     += sessionCost;
        daily[ymd].messages += cd.messageCount || 0;
        if (!monthly[ym]) monthly[ym] = { cost: 0, messages: 0, tokens: emptyTokens(), cacheSavings: 0 };
        monthly[ym].cost     += sessionCost;
        monthly[ym].messages += cd.messageCount || 0;
      }
    }

    // Compaction events: attribute to their actual timestamp, not amortized
    for (const ev of (cd.compactionEvents || [])) {
      if (!ev.ts) continue;
      const p = TOKEN_PRICING[ev.model] || DEFAULT_PRICING;
      const evCost = (ev.preTokens / 1_000_000) * p.input + (ev.postTokens / 1_000_000) * p.output;
      if (!evCost) continue;
      const d = new Date(ev.ts);
      const ymd = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
      const ym  = ymd.slice(0, 7);
      if (!daily[ymd]) daily[ymd] = { cost: 0, messages: 0, tokens: emptyTokens(), cacheSavings: 0, latencies: [], modelBreakdown: {} };
      daily[ymd].cost             += evCost;
      daily[ymd].tokens.input     += ev.preTokens;
      daily[ymd].tokens.output    += ev.postTokens;
      if (!daily[ymd].modelBreakdown[ev.model]) daily[ymd].modelBreakdown[ev.model] = { cost: 0, tokens: 0 };
      daily[ymd].modelBreakdown[ev.model].cost   += evCost;
      daily[ymd].modelBreakdown[ev.model].tokens += ev.preTokens + ev.postTokens;
      if (!monthly[ym]) monthly[ym] = { cost: 0, messages: 0, tokens: emptyTokens(), cacheSavings: 0 };
      monthly[ym].cost            += evCost;
      monthly[ym].tokens.input    += ev.preTokens;
      monthly[ym].tokens.output   += ev.postTokens;
    }
  }

  // ── Finalize ──────────────────────────────────────────────────────────────
  for (const d of Object.values(daily)) {
    d.cost         = r3(d.cost);
    d.cacheSavings = r3(d.cacheSavings);
    d.tokens.input      = Math.round(d.tokens.input);
    d.tokens.output     = Math.round(d.tokens.output);
    d.tokens.cacheWrite = Math.round(d.tokens.cacheWrite);
    d.tokens.cacheRead  = Math.round(d.tokens.cacheRead);
    d.latencies = d.latencies.sort((a, b) => a - b).slice(0, 500);
    if (d.modelBreakdown) {
      for (const m of Object.values(d.modelBreakdown)) { m.cost = r3(m.cost); m.tokens = Math.round(m.tokens); }
    }
  }
  for (const m of Object.values(monthly)) {
    m.cost         = r3(m.cost);
    m.cacheSavings = r3(m.cacheSavings);
    m.tokens.input      = Math.round(m.tokens.input);
    m.tokens.output     = Math.round(m.tokens.output);
    m.tokens.cacheWrite = Math.round(m.tokens.cacheWrite);
    m.tokens.cacheRead  = Math.round(m.tokens.cacheRead);
  }
  for (const m of Object.values(modelAgg)) {
    m.cost   = r3(m.cost);
    m.tokens = Math.round(m.tokens);
  }
  sessions.sort((a, b) => b.cost - a.cost);

  // ── Write snapshot ────────────────────────────────────────────────────────
  const snapshot = { generatedAt: new Date().toISOString(), daily, monthly, sessions, modelBreakdown: modelAgg };
  const tmp = SNAPSHOT_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(snapshot), 'utf8');
  fs.renameSync(tmp, SNAPSHOT_PATH);

  console.log(`[Precompute] ${sessions.length} sessions · ${Object.keys(daily).length} days · ${Object.keys(monthly).length} months (${Date.now() - t0}ms)`);
  return snapshot;
}

module.exports = { runPrecompute, SNAPSHOT_PATH };

if (require.main === module) runPrecompute();
