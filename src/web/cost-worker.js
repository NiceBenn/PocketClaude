/**
 * Cost calculation worker thread.
 * Runs JSONL parsing off the main event loop to prevent terminal I/O freezes.
 * Receives { jsonlPath, pricing, defaultPricing } messages,
 * returns the calculated cost breakdown.
 *
 * Plan 14-03 (COST-04) wires this module as `claudeProvider.costAdapter`,
 * which means the file must be safe to `require()` from the main thread.
 * The parentPort.on() listener registration is now guarded behind
 * `if (parentPort)` so that requiring the file outside a worker context
 * (e.g. from the provider object, from tests, or from documentation
 * tooling) is a no-op rather than a crash. Worker-thread behavior is
 * unchanged: when run as a Worker, parentPort is non-null and the
 * listener is registered exactly as before.
 */
const { parentPort } = require('worker_threads');
const fs = require('fs');

if (parentPort) {
  parentPort.on('message', (msg) => {
    const { id, jsonlPath, pricing, defaultPricing } = msg;

    try {
      if (msg.dashboard) {
        const { runPrecompute, buildDashboard } = require('./cost-precompute');
        const snapshot = runPrecompute(msg.force);
        const result = msg.period ? buildDashboard(snapshot, msg.period, pricing) : { ok: true };
        parentPort.postMessage({ id, result });
        return;
      }
      const result = calculateSessionCost(jsonlPath, pricing, defaultPricing);
      parentPort.postMessage({ id, result });
    } catch (err) {
      parentPort.postMessage({ id, error: err.message });
    }
  });
}

/**
 * Parse a JSONL file and calculate token usage and estimated cost.
 * Aggregates usage across all assistant messages, grouped by model.
 * @param {string} jsonlPath - Absolute path to the .jsonl file
 * @param {object} pricing - Model pricing table
 * @param {object} defaultPricing - Default pricing for unknown models
 * @returns {object} Token and cost breakdown
 */
function calculateSessionCost(jsonlPath, pricing, defaultPricing) {
  const content = fs.readFileSync(jsonlPath, 'utf-8');
  const lines = content.split('\n').filter(l => l.trim());

  const totals = { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 };
  const modelBreakdown = {};
  const seenMessageIds = new Set();
  let messageCount = 0;
  let firstMessage = null;
  let lastMessage = null;

  // Context growth tracking
  let latestInputTokens = 0;
  let peakInputTokens = 0;
  const contextSamples = [];

  // Response latency tracking: user message ts → first assistant ts
  const responseTimes = [];
  let lastUserTs = null;
  let lastSeenModel = 'unknown';
  const compactionEvents = [];
  const turnCosts = [];
  const cost = { input: 0, output: 0, cacheWrite: 0, cacheRead: 0, total: 0 };

  for (const line of lines) {
    try {
      const entry = JSON.parse(line);

      // Track user message timestamps for response latency
      if (entry.type === 'user' && !entry.isSidechain && entry.timestamp) {
        lastUserTs = entry.timestamp;
      }

      // Context compaction: collect as timestamped events, attributed separately in precompute
      if (entry.type === 'system' && entry.subtype === 'compact_boundary') {
        const meta = entry.compactMetadata;
        if (meta && entry.timestamp && (meta.preTokens || meta.postTokens)) {
          compactionEvents.push({
            ts:         entry.timestamp,
            model:      lastSeenModel,
            preTokens:  meta.preTokens  || 0,
            postTokens: meta.postTokens || 0,
          });
        }
        continue;
      }

      if (entry.type !== 'assistant') continue;

      // Compute response latency for this assistant turn
      let pendingLatencyMs = undefined;
      if (!entry.isSidechain && entry.timestamp && lastUserTs) {
        const latencyMs = new Date(entry.timestamp) - new Date(lastUserTs);
        if (latencyMs >= 0 && latencyMs < 600_000) {
          pendingLatencyMs = latencyMs;
          responseTimes.push({ ts: entry.timestamp, latencyMs });
        }
        lastUserTs = null;
      }

      const msg = entry.message;
      if (!msg || !msg.usage) continue;

      if (msg.id) {
        if (seenMessageIds.has(msg.id)) continue;
        seenMessageIds.add(msg.id);
      }

      messageCount++;
      const ts = entry.timestamp || null;
      if (ts && (!firstMessage || ts < firstMessage)) firstMessage = ts;
      if (ts && (!lastMessage || ts > lastMessage)) lastMessage = ts;

      const usage = msg.usage;
      const model = msg.model || 'unknown';
      if (model !== '<synthetic>') lastSeenModel = model;
      const inputTokens = usage.input_tokens || 0;
      const outputTokens = usage.output_tokens || 0;
      const cacheWriteTokens = usage.cache_creation_input_tokens || 0;
      const cacheReadTokens = usage.cache_read_input_tokens || 0;

      totals.input += inputTokens;
      totals.output += outputTokens;
      totals.cacheWrite += cacheWriteTokens;
      totals.cacheRead += cacheReadTokens;

      latestInputTokens = inputTokens;
      if (inputTokens > peakInputTokens) peakInputTokens = inputTokens;
      contextSamples.push({ msg: messageCount, tokens: inputTokens, ts });

      if (!modelBreakdown[model]) {
        modelBreakdown[model] = { input: 0, output: 0, cacheWrite: 0, cacheRead: 0, cost: 0 };
      }
      modelBreakdown[model].input += inputTokens;
      modelBreakdown[model].output += outputTokens;
      modelBreakdown[model].cacheWrite += cacheWriteTokens;
      modelBreakdown[model].cacheRead += cacheReadTokens;

      const p = pricing[model] || defaultPricing;
      const inputCost      = (inputTokens      / 1_000_000) * p.input;
      const outputCost     = (outputTokens     / 1_000_000) * p.output;
      const cacheWriteCost = (cacheWriteTokens / 1_000_000) * p.cacheWrite;
      const cacheReadCost  = (cacheReadTokens  / 1_000_000) * p.cacheRead;
      const msgCost = inputCost + outputCost + cacheWriteCost + cacheReadCost;
      modelBreakdown[model].cost = Math.round((modelBreakdown[model].cost + msgCost) * 1_000_000) / 1_000_000;
      cost.input      += inputCost;
      cost.output     += outputCost;
      cost.cacheWrite += cacheWriteCost;
      cost.cacheRead  += cacheReadCost;
      if (ts) {
        turnCosts.push({ ts, model, cost: msgCost, input: inputTokens, output: outputTokens, cacheWrite: cacheWriteTokens, cacheRead: cacheReadTokens, latencyMs: pendingLatencyMs });
      }
    } catch (_) {
      // Skip malformed lines
    }
  }

  // Session and dashboard totals use the same separately timestamped compactions.
  for (const { model, preTokens, postTokens } of compactionEvents) {
    const p = pricing[model] || defaultPricing;
    const input = preTokens * p.input / 1e6;
    const output = postTokens * p.output / 1e6;
    totals.input += preTokens;
    totals.output += postTokens;
    cost.input += input;
    cost.output += output;
    const row = modelBreakdown[model] ||= { input: 0, output: 0, cacheWrite: 0, cacheRead: 0, cost: 0 };
    row.input += preTokens;
    row.output += postTokens;
    row.cost += input + output;
  }

  // Downsample context growth to max 50 points
  let contextGrowth = contextSamples;
  if (contextSamples.length > 50) {
    const step = Math.ceil(contextSamples.length / 50);
    contextGrowth = contextSamples.filter((_, i) => i % step === 0 || i === contextSamples.length - 1);
  }

  cost.input      = Math.round(cost.input      * 1_000_000) / 1_000_000;
  cost.output     = Math.round(cost.output     * 1_000_000) / 1_000_000;
  cost.cacheWrite = Math.round(cost.cacheWrite * 1_000_000) / 1_000_000;
  cost.cacheRead  = Math.round(cost.cacheRead  * 1_000_000) / 1_000_000;
  cost.total      = Math.round((cost.input + cost.output + cost.cacheWrite + cost.cacheRead) * 1_000_000) / 1_000_000;

  return {
    tokens: {
      input: totals.input,
      output: totals.output,
      cacheWrite: totals.cacheWrite,
      cacheRead: totals.cacheRead,
      total: totals.input + totals.output + totals.cacheWrite + totals.cacheRead,
    },
    cost,
    modelBreakdown,
    messageCount,
    firstMessage,
    lastMessage,
    quota: {
      latestInputTokens,
      peakInputTokens,
      contextGrowth,
    },
    responseTimes,
    compactionEvents,
    turnCosts,
  };
}

module.exports = { calculateSessionCost };
