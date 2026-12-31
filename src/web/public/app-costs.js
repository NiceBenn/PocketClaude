/**
 * app-costs.js — Cost Dashboard rendering, lazy-loaded on first Cost tab open.
 * Extends CWMApp.prototype with _loadCostsImpl, renderCostsDashboard, renderCostChart.
 * Loaded by CWMApp.loadCosts() via dynamic <script> injection; never on the critical path.
 */
/* global CWMApp */
'use strict';

Object.assign(CWMApp.prototype, {
async _loadCostsImpl(period) {
  if (!period) {
    period = this._costsPeriod || 'week';
  }
  this._costsPeriod = period;
  const request = this._costsRequest = (this._costsRequest || 0) + 1;

  // Update period selector active state
  if (this.els.costsPeriodSelector) {
    this.els.costsPeriodSelector.querySelectorAll('.costs-period-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.period === period);
    });
  }

  const body = this.els.costsBody;
  if (!body) return;

  try {
    const data = await this.api('GET', `/api/cost/dashboard?period=${period}`);
    if (request === this._costsRequest) this.renderCostsDashboard(data);
  } catch (err) {
    if (request !== this._costsRequest) return;
    body.innerHTML = `<div class="costs-loading">Failed to load cost data: ${err.message}</div>`;
  }
},

/**
 * Render the full costs dashboard into the costs body element.
 * @param {object} data - Dashboard data from /api/cost/dashboard
 */
renderCostsDashboard(data) {
  const body = this.els.costsBody;
  if (!body) return;

  const { period, summary, timeline, byModel, byWorkspace, sessions } = data;
  const isDay = period === 'day';

  // Phase 18-04 (COST-03): when any enabled provider is cost-unsupported
  // (Codex today), the aggregate cards / breakdowns disclose "(Claude only)"
  // so users understand the totals exclude Codex traffic rather than
  // assuming Codex usage was zero. Computed once from state.providers.
  const providers = this.state.providers || [];
  const claudeOnly = Array.isArray(providers)
    && providers.some(p => p && p.enabled && p.supportsCost === false);
  const claudeOnlySuffix = claudeOnly ? ' (Claude only)' : '';

  // Format currency helper
  const fmtCost = (v) => {
    if (v >= 100) return '¥' + v.toFixed(0);
    if (v >= 10) return '¥' + v.toFixed(1);
    if (v >= 1) return '¥' + v.toFixed(2);
    return '¥' + v.toFixed(3);
  };

  // Format token count helper
  const fmtTokens = (v) => {
    if (v >= 1_000_000) return (v / 1_000_000).toFixed(1) + 'M';
    if (v >= 1_000) return (v / 1_000).toFixed(0) + 'K';
    return v.toString();
  };

  // Format duration (ms) helper
  const fmtDuration = (ms) => {
    if (ms == null) return 'N/A';
    if (ms >= 60_000) return (ms / 60_000).toFixed(1) + 'm';
    if (ms >= 1_000) return (ms / 1_000).toFixed(1) + 's';
    return ms + 'ms';
  };

  // Friendly model name helper
  const fmtModel = (m) => {
    if (m.includes('opus-4-6')) return 'Opus 4.6';
    if (m.includes('opus-4-5')) return 'Opus 4.5';
    if (m.includes('opus-4-1')) return 'Opus 4.1';
    if (m.includes('opus-4-0') || m.includes('opus-4-2')) return 'Opus 4';
    if (m.includes('sonnet-4-5')) return 'Sonnet 4.5';
    if (m.includes('sonnet-4-0') || m.includes('sonnet-4-2')) return 'Sonnet 4';
    if (m.includes('3-7-sonnet')) return 'Sonnet 3.7';
    if (m.includes('haiku-4-5')) return 'Haiku 4.5';
    if (m.includes('3-5-haiku')) return 'Haiku 3.5';
    if (m.includes('3-haiku')) return 'Haiku 3';
    return m.replace('claude-', '');
  };

  // Color palette for breakdown bars (Catppuccin accent colors)
  const barColors = ['var(--green)', 'var(--blue)', 'var(--mauve)', 'var(--peach)', 'var(--red)', 'var(--yellow)', 'var(--teal)', 'var(--pink)'];

  let html = '';

  // ── Summary Cards ──
  const totalTokenCount = (summary.totalTokens.input || 0) + (summary.totalTokens.output || 0) +
    (summary.totalTokens.cacheWrite || 0) + (summary.totalTokens.cacheRead || 0);
  let card2;
  if (isDay) {
    card2 = `<div class="costs-card">
        <div class="costs-card-label">P90 Response Time</div>
        <div class="costs-card-value blue">${fmtDuration(summary.p90LatencyMs)}</div>
        <div class="costs-card-sub">${summary.p90SampleCount > 0 ? 'based on ' + summary.p90SampleCount + ' responses' : 'no data'}</div>
      </div>`;
  } else if (period === 'week') {
    const peakDay = timeline.length > 0
      ? timeline.reduce((a, b) => b.cost > a.cost ? b : a)
      : null;
    const DAY_NAMES_FULL = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const peakLabel = peakDay && peakDay.cost > 0
      ? DAY_NAMES_FULL[new Date(peakDay.date + 'T00:00:00').getDay()]
      : null;
    card2 = `<div class="costs-card">
        <div class="costs-card-label">Peak Day</div>
        <div class="costs-card-value blue" style="font-size:18px">${peakLabel || '--'}</div>
        <div class="costs-card-sub">${peakDay && peakDay.cost > 0 ? fmtCost(peakDay.cost) + ' · ' + peakDay.messages + ' calls' : 'no data'}</div>
      </div>`;
  } else if (period === 'month') {
    const br = summary.burnRate !== null ? summary.burnRate : 0;
    const brColor = br >= 90 ? 'var(--red)' : br >= 70 ? 'var(--peach)' : 'var(--green)';
    const remaining = Math.max(0, summary.monthlyBudget - summary.periodCost);
    card2 = `<div class="costs-card">
        <div class="costs-card-label">Burn Rate</div>
        <div class="costs-card-value" style="color:${brColor}">${br.toFixed(1)}%</div>
        <div class="costs-card-sub">¥${remaining.toFixed(0)} remaining of ¥${summary.monthlyBudget}</div>
      </div>`;
  } else if (period === 'all') {
    const saveRate = summary.periodCost > 0
      ? Math.round((summary.cacheSavings / (summary.periodCost + summary.cacheSavings)) * 10000) / 100 : 0;
    const srColor = saveRate >= 30 ? 'var(--green)' : saveRate >= 10 ? 'var(--teal)' : 'var(--subtext0)';
    const noCacheCost = summary.periodCost + summary.cacheSavings;
    card2 = `<div class="costs-card">
        <div class="costs-card-label">Cache Savings Rate</div>
        <div class="costs-card-value" style="color:${srColor}">${saveRate.toFixed(1)}%</div>
        <div class="costs-card-sub">saved ${fmtCost(summary.cacheSavings)} vs ${fmtCost(noCacheCost)} no-cache</div>
      </div>`;
  }
  html += `<div class="costs-summary">
    <div class="costs-card">
      <div class="costs-card-label">Total Cost${claudeOnlySuffix}</div>
      <div class="costs-card-value green">${fmtCost(summary.periodCost)}</div>
      <div class="costs-card-sub">${fmtTokens(totalTokenCount)} tokens</div>
    </div>
    ${card2}
    <div class="costs-card">
      <div class="costs-card-label">Total Responses</div>
      <div class="costs-card-value mauve">${summary.messageCount.toLocaleString()}</div>
      <div class="costs-card-sub">${summary.messageCount > 0 ? fmtCost(summary.periodCost / summary.messageCount) + ' avg / call' : 'no data'}</div>
    </div>
    <div class="costs-card">
      <div class="costs-card-label">Cache Savings</div>
      <div class="costs-card-value peach">${fmtCost(summary.cacheSavings)}</div>
      <div class="costs-card-sub">${fmtTokens(summary.totalTokens.cacheRead || 0)} cache hits</div>
    </div>
  </div>`;

  // ── Timeline Chart ──
  html += `<div class="costs-chart-section">
    <h3 class="costs-chart-title">Cost Over Time</h3>
    <div class="costs-chart-container" id="costs-chart-container">
      ${timeline.length > 1
        ? '<div class="costs-chart-tooltip" id="costs-chart-tooltip"><div class="costs-chart-tooltip-date"></div><div class="costs-chart-tooltip-value"></div></div>'
        : '<div class="costs-chart-empty">Not enough data for timeline</div>'}
    </div>
  </div>`;

  // ── Breakdown: By Model + By Workspace ──
  html += '<div class="costs-breakdown">';

  // Phase 18-04 (COST-03): inline disclosure note above the breakdowns so
  // the "(Claude only)" suffix on the summary cards is not the only signal.
  // The byModel and byWorkspace data is Claude-only by nature today (the
  // cost worker walks Claude JSONL transcripts) so a one-line note is
  // sufficient; full Codex cost tracking is v1.3 scope.
  if (claudeOnly) {
    html += '<div class="costs-note" style="grid-column: 1 / -1; font-size: 12px; color: var(--text-tertiary); margin-bottom: 4px;">Codex cost tracking not yet supported; aggregates reflect Claude usage only.</div>';
  }

  for (const [title, rows] of [['By Model', byModel], ['By Project', byWorkspace]]) {
    html += '<div class="costs-breakdown-card"><h3 class="costs-breakdown-title">' + title + '</h3>';
    if (!rows.length) html += '<div class="costs-breakdown-empty">No data for this period</div>';
    const largest = rows[0]?.cost || 1;
    rows.forEach((row, i) => {
      const label = this.escapeHtml(row.model ? fmtModel(row.model) : row.name);
      const width = Math.min(100, row.cost / largest * 100);
      html += '<div class="costs-breakdown-item">' +
        '<span class="costs-breakdown-label" title="' + label + '">' + label + '</span>' +
        '<div class="costs-breakdown-bar-track"><div class="costs-breakdown-bar" style="width:' +
        width + '%;background:' + barColors[i % barColors.length] + '"></div></div>' +
        '<span class="costs-breakdown-value">' + fmtCost(row.cost) + '</span></div>';
    });
    html += '</div>';
  }
  html += '</div>';

  // ── Session Cost Table ──
  html += `<div class="costs-sessions-section">
    <div class="costs-sessions-header">
      <h3 class="costs-sessions-title">Sessions</h3>
      <input type="text" class="costs-sessions-search" id="costs-sessions-search" placeholder="Filter sessions..." />
    </div>`;

  if (sessions.length === 0) {
    html += '<div class="costs-sessions-empty">No session cost data available</div>';
  } else {
    html += `<div class="costs-sessions-tbody-wrap"><table class="costs-sessions-table">
      <thead><tr>
        <th data-sort="name">Name</th>
        <th data-sort="workspace">Project</th>
        <th data-sort="cost" class="sort-active">Cost</th>
        <th data-sort="messages">Msgs</th>
        <th data-sort="model">Model</th>
      </tr></thead>
      <tbody id="costs-sessions-tbody">`;
    for (const s of sessions) {
      // Phase 18-04 (COST-02/03): per-row em-dash for cost-unsupported
      // providers. data-provider rides the row so per-provider styling
      // can be added without re-render. The provider field is populated
      // server-side by /api/cost/dashboard (Phase 18-04 server change).
      const rowLacksCost = this._sessionProviderLacksCost(s);
      const rowProvider = this.escapeHtml(s.provider || 'claude'); /* gsd:provider-literal-allowed */
      const costCell = rowLacksCost
        ? `<td class="cost-cell cost-cell-na" title="Cost not tracked for this provider">&mdash;</td>`
        : `<td class="cost-cell">${fmtCost(s.cost)}</td>`;
      html += `<tr data-session-id="${s.id}" data-provider="${rowProvider}" class="costs-session-row">
        <td class="name-cell" title="${this.escapeHtml(s.name)}">${this.escapeHtml(s.name)}</td>
        <td class="workspace-cell" title="${this.escapeHtml(s.workspaceName)}">${this.escapeHtml(s.workspaceName)}</td>
        ${costCell}
        <td>${s.messageCount}</td>
        <td class="model-cell">${fmtModel(s.model)}</td>
      </tr>`;
    }
    html += '</tbody></table></div>';
  }
  html += '</div>';

  body.innerHTML = html;

  // ── Render SVG chart if we have timeline data ──
  if (timeline.length > 1) {
    this.renderCostChart(timeline, period);
  }

  // ── Wire up session search filter ──
  const searchInput = document.getElementById('costs-sessions-search');
  const tbody = document.getElementById('costs-sessions-tbody');
  if (searchInput && tbody) {
    searchInput.addEventListener('input', () => {
      const q = searchInput.value.toLowerCase();
      tbody.querySelectorAll('.costs-session-row').forEach(row => {
        const name = (row.querySelector('.name-cell')?.textContent || '').toLowerCase();
        const ws = (row.querySelector('.workspace-cell')?.textContent || '').toLowerCase();
        row.hidden = q && !name.includes(q) && !ws.includes(q);
      });
    });
  }

  // ── Wire up table sorting ──
  const table = body.querySelector('.costs-sessions-table');
  if (table && tbody) {
    this._costsSortCol = 'cost';
    this._costsSortAsc = false;
    this._costsSessionsData = sessions;

    table.querySelectorAll('th[data-sort]').forEach(th => {
      th.addEventListener('click', () => {
        const col = th.dataset.sort;
        if (this._costsSortCol === col) {
          this._costsSortAsc = !this._costsSortAsc;
        } else {
          this._costsSortCol = col;
          this._costsSortAsc = col === 'name' || col === 'workspace'; // alpha default asc
        }
        // Update header styling
        table.querySelectorAll('th').forEach(h => {
          h.classList.remove('sort-active', 'sort-asc');
        });
        th.classList.add('sort-active');
        if (this._costsSortAsc) th.classList.add('sort-asc');

        // Sort and re-render rows
        this._sortCostsTable(tbody);
      });
    });
  }

  // ── Wire up row click to navigate to session ──
  if (tbody) {
    tbody.querySelectorAll('.costs-session-row').forEach(row => {
      row.style.cursor = 'pointer';
      row.addEventListener('click', () => {
        const sid = row.dataset.sessionId;
        if (sid) {
          this.state.selectedSession = sid;
          this.setViewMode('workspace');
          this.selectSession(sid);
        }
      });
    });
  }
},

/**
 * Sort the costs session table body by current sort column/direction.
 * @param {HTMLElement} tbody - Table body element
 */
_sortCostsTable(tbody) {
  const data = this._costsSessionsData;
  if (!data) return;

  const col = this._costsSortCol;
  const asc = this._costsSortAsc;

  const sorted = [...data].sort((a, b) => {
    let va, vb;
    switch (col) {
      case 'name': va = (a.name || '').toLowerCase(); vb = (b.name || '').toLowerCase(); break;
      case 'workspace': va = (a.workspaceName || '').toLowerCase(); vb = (b.workspaceName || '').toLowerCase(); break;
      case 'cost': va = a.cost; vb = b.cost; break;
      case 'messages': va = a.messageCount; vb = b.messageCount; break;
      case 'model': va = a.model || ''; vb = b.model || ''; break;
      default: return 0;
    }
    if (va < vb) return asc ? -1 : 1;
    if (va > vb) return asc ? 1 : -1;
    return 0;
  });

  const fmtCost = (v) => {
    if (v >= 100) return '¥' + v.toFixed(0);
    if (v >= 10) return '¥' + v.toFixed(1);
    if (v >= 1) return '¥' + v.toFixed(2);
    return '¥' + v.toFixed(3);
  };
  const fmtModel = (m) => {
    if (m.includes('opus-4-6')) return 'Opus 4.6';
    if (m.includes('opus-4-5')) return 'Opus 4.5';
    if (m.includes('opus-4-1')) return 'Opus 4.1';
    if (m.includes('opus-4-0') || m.includes('opus-4-2')) return 'Opus 4';
    if (m.includes('sonnet-4-5')) return 'Sonnet 4.5';
    if (m.includes('sonnet-4-0') || m.includes('sonnet-4-2')) return 'Sonnet 4';
    if (m.includes('3-7-sonnet')) return 'Sonnet 3.7';
    if (m.includes('haiku-4-5')) return 'Haiku 4.5';
    if (m.includes('3-5-haiku')) return 'Haiku 3.5';
    if (m.includes('3-haiku')) return 'Haiku 3';
    return m.replace('claude-', '');
  };

  let rowsHtml = '';
  for (const s of sorted) {
    // Phase 18-04 (COST-02/03): mirror the initial-render's em-dash
    // logic on every sort re-render so the disclosure does not drop
    // when the user clicks a column header.
    const rowLacksCost = this._sessionProviderLacksCost(s);
    const rowProvider = this.escapeHtml(s.provider || 'claude'); /* gsd:provider-literal-allowed */
    const costCell = rowLacksCost
      ? `<td class="cost-cell cost-cell-na" title="Cost not tracked for this provider">&mdash;</td>`
      : `<td class="cost-cell">${fmtCost(s.cost)}</td>`;
    rowsHtml += `<tr data-session-id="${s.id}" data-provider="${rowProvider}" class="costs-session-row" style="cursor:pointer">
      <td class="name-cell" title="${this.escapeHtml(s.name)}">${this.escapeHtml(s.name)}</td>
      <td class="workspace-cell" title="${this.escapeHtml(s.workspaceName)}">${this.escapeHtml(s.workspaceName)}</td>
      ${costCell}
      <td>${s.messageCount}</td>
      <td class="model-cell">${fmtModel(s.model)}</td>
    </tr>`;
  }
  tbody.innerHTML = rowsHtml;
  document.getElementById('costs-sessions-search')?.dispatchEvent(new Event('input'));

  // Re-wire row clicks
  tbody.querySelectorAll('.costs-session-row').forEach(row => {
    row.addEventListener('click', () => {
      const sid = row.dataset.sessionId;
      if (sid) {
        this.state.selectedSession = sid;
        this.setViewMode('workspace');
        this.selectSession(sid);
      }
    });
  });
},

/**
 * Render an SVG line chart for cost timeline data.
 * Pure SVG - no chart library needed.
 * @param {Array<{date, cost, tokens, messages}>} timeline - Daily cost data
 */
renderCostChart(timeline, period) {
  const container = document.getElementById('costs-chart-container');
  if (!container || timeline.length < 1) return;

  const tooltip = document.getElementById('costs-chart-tooltip');

  // Chart dimensions (SVG viewBox coordinates)
  const W = 600, H = 180;
  const padL = 50, padR = 15, padT = 15, padB = 30;
  const chartW = W - padL - padR;
  const chartH = H - padT - padB;

  const maxCost = Math.max(...timeline.map(d => d.cost), 0.01);
  const n = timeline.length;

  // Map data to SVG coordinates (single-point: center horizontally)
  const points = timeline.map((d, i) => ({
    x: n === 1 ? padL + chartW / 2 : padL + (i / (n - 1)) * chartW,
    y: padT + chartH - (d.cost / maxCost) * chartH,
    date: d.date,
    cost: d.cost,
    messages: d.messages || 0,
  }));

  // Build SVG
  let svg = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet">`;

  // Y-axis grid lines + labels (4 lines)
  for (let i = 0; i <= 4; i++) {
    const y = padT + (i / 4) * chartH;
    const val = maxCost * (1 - i / 4);
    svg += `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" class="chart-grid"/>`;
    svg += `<text x="${padL - 6}" y="${y + 3}" class="chart-label chart-label-y">¥${val >= 1 ? val.toFixed(1) : val.toFixed(2)}</text>`;
  }

  // Area fill polygon
  const areaPoints = points.map(p => `${p.x},${p.y}`).join(' ');
  svg += `<polygon class="chart-area" points="${points[0].x},${padT + chartH} ${areaPoints} ${points[n - 1].x},${padT + chartH}"/>`;

  // Line
  svg += `<polyline class="chart-line" points="${areaPoints}"/>`;

  // Data dots
  points.forEach((p, i) => {
    svg += `<circle class="chart-dot" cx="${p.x}" cy="${p.y}" r="3" data-idx="${i}"/>`;
  });

  // X-axis labels (show up to 7 labels, evenly spaced)
  const isHourly = timeline.length > 0 && timeline[0].date.length === 13; // "2026-06-03T14"
  const isWeekly = period === 'week';
  const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const isMonthly = period === 'all';
  const fmtXLabel = (dateStr) => {
    if (isHourly) return dateStr.substring(11, 13) + ':00';
    if (isMonthly) {
      // dateStr is "YYYY-MM"
      const d = new Date(dateStr + '-01T00:00:00');
      return d.toLocaleDateString('en-US', { month: 'short', year: '2-digit' });
    }
    const dateObj = new Date(dateStr + 'T00:00:00');
    if (isWeekly) return DAY_NAMES[dateObj.getDay()];
    return dateObj.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  };
  const labelCount = Math.min(7, n);
  const labelStep = n <= 1 ? 1 : Math.max(1, Math.floor((n - 1) / (labelCount - 1)));
  for (let i = 0; i < n; i += labelStep) {
    const p = points[i];
    svg += `<text x="${p.x}" y="${H - 5}" class="chart-label" text-anchor="middle">${fmtXLabel(p.date)}</text>`;
  }
  // Always show last label if not already shown
  if ((n - 1) % labelStep !== 0) {
    const p = points[n - 1];
    svg += `<text x="${p.x}" y="${H - 5}" class="chart-label" text-anchor="middle">${fmtXLabel(p.date)}</text>`;
  }

  svg += '</svg>';

  // Insert SVG before tooltip
  if (tooltip) {
    const svgWrapper = document.createElement('div');
    svgWrapper.innerHTML = svg;
    container.insertBefore(svgWrapper.firstChild, tooltip);
  } else {
    container.innerHTML = svg;
  }

  // Tooltip hover interaction
  if (tooltip) {
    container.querySelectorAll('.chart-dot').forEach(dot => {
      dot.addEventListener('mouseenter', (e) => {
        const idx = parseInt(e.target.dataset.idx);
        const p = points[idx];
        if (!p) return;

        tooltip.querySelector('.costs-chart-tooltip-date').textContent = '';
        tooltip.querySelector('.costs-chart-tooltip-value').textContent =
          `¥${p.cost >= 1 ? p.cost.toFixed(2) : p.cost.toFixed(3)} · ${p.messages} responses`;

        // Position tooltip near the dot
        const rect = container.getBoundingClientRect();
        const dotRect = e.target.getBoundingClientRect();
        tooltip.style.left = (dotRect.left - rect.left - 40) + 'px';
        tooltip.style.top = (dotRect.top - rect.top - 45) + 'px';
        tooltip.classList.add('visible');
      });

      dot.addEventListener('mouseleave', () => {
        tooltip.classList.remove('visible');
      });
    });
  }
}


});


window.__cwmCostsLoaded = true;
