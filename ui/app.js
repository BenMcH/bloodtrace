(function () {
  'use strict';

  var TRACE_LIMIT = 100;
  var AUTO_REFRESH_MS = 5000;
  var SEARCH_DEBOUNCE_MS = 250;

  var state = {
    stats: null,
    statsError: null,
    statsLoading: false,
    statsSeq: 0,

    traces: [],
    tracesTotal: 0,
    tracesError: null,
    tracesLoading: false,
    tracesSeq: 0,

    search: '',
    searchTimer: null,

    selectedTraceId: null,
    selectedSpanId: null,
    traceDetail: null,
    detailError: null,
    detailLoading: false,
    detailSeq: 0,

    autoRefresh: false,
    autoRefreshTimer: null
  };

  var els = {};

  /* ---------- Utilities ---------- */

  function esc(value) {
    if (value === null || value === undefined) return '';
    return String(value).replace(/[&<>"']/g, function (ch) {
      switch (ch) {
        case '&': return '&amp;';
        case '<': return '&lt;';
        case '>': return '&gt;';
        case '"': return '&quot;';
        case "'": return '&#39;';
        default: return ch;
      }
    });
  }

  function hasOwn(obj, key) {
    return !!obj && Object.prototype.hasOwnProperty.call(obj, key);
  }

  function toBigInt(value) {
    if (value === null || value === undefined || value === '') return null;
    try {
      if (typeof value === 'bigint') return value;
      if (typeof value === 'number') {
        if (!Number.isFinite(value)) return null;
        return BigInt(Math.trunc(value));
      }
      var s = String(value).trim();
      if (!/^-?\d+$/.test(s)) return null;
      return BigInt(s);
    } catch (err) {
      return null;
    }
  }

  function finiteNumber(value) {
    if (value === null || value === undefined || value === '') return null;
    var n = Number(value);
    return Number.isFinite(n) ? n : null;
  }

  function formatInt(value) {
    var n = finiteNumber(value);
    if (n === null) return '\u2014';
    return Math.round(n).toLocaleString('en-US');
  }

  function formatCost(value) {
    var n = finiteNumber(value);
    if (n === null || n <= 0) return '$0.00';
    var digits;
    if (n >= 1) digits = 2;
    else if (n >= 0.01) digits = 4;
    else if (n >= 0.000001) digits = 6;
    else digits = 8;
    return '$' + n.toLocaleString('en-US', {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits
    });
  }

  function costTitle(value) {
    var n = finiteNumber(value);
    if (n === null) return 'Cost in USD';
    return 'USD ' + n.toFixed(10).replace(/0+$/, '').replace(/\.$/, '');
  }

  function formatDuration(ms) {
    var n = finiteNumber(ms);
    if (n === null || n < 0) return '\u2014';
    if (n < 1) return n.toFixed(2) + ' ms';
    if (n < 1000) return (n >= 100 ? n.toFixed(0) : n.toFixed(1)) + ' ms';
    if (n < 60000) return (n / 1000).toFixed(2) + ' s';
    var mins = Math.floor(n / 60000);
    var secs = (n % 60000) / 1000;
    return mins + 'm ' + secs.toFixed(1) + 's';
  }

  function nanosToDate(nanos) {
    var ns = toBigInt(nanos);
    if (ns === null) return null;
    try {
      var ms = Number(ns / 1000000n);
      if (!Number.isFinite(ms)) return null;
      var d = new Date(ms);
      return isNaN(d.getTime()) ? null : d;
    } catch (err) {
      return null;
    }
  }

  function pad2(n) {
    return n < 10 ? '0' + n : String(n);
  }

  function formatDateTime(d) {
    if (!d) return '\u2014';
    try {
      var datePart = d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
      var timePart = pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
      return datePart + ' ' + timePart + '.' + String(d.getMilliseconds()).padStart(3, '0');
    } catch (err) {
      return String(d);
    }
  }

  function formatShortTime(d) {
    if (!d) return '\u2014';
    try {
      return d.toLocaleString(undefined, {
        month: 'short',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false
      });
    } catch (err) {
      return formatDateTime(d);
    }
  }

  function traceStartDate(trace) {
    if (trace && trace.start_time_iso) {
      var d = new Date(trace.start_time_iso);
      if (!isNaN(d.getTime())) return d;
    }
    return nanosToDate(trace && trace.start_time_unix_nano);
  }

  function prettyMaybeJson(value) {
    if (value === null || value === undefined) return '';
    if (typeof value === 'object') {
      try {
        return JSON.stringify(value, null, 2);
      } catch (err) {
        return String(value);
      }
    }
    var raw = String(value);
    var trimmed = raw.trim();
    if (!trimmed) return raw;
    var looksJson = (trimmed.charAt(0) === '{' && trimmed.charAt(trimmed.length - 1) === '}') ||
      (trimmed.charAt(0) === '[' && trimmed.charAt(trimmed.length - 1) === ']') ||
      (trimmed.charAt(0) === '"' && trimmed.charAt(trimmed.length - 1) === '"');
    if (!looksJson) return raw;
    try {
      var parsed = JSON.parse(trimmed);
      if (parsed !== null && typeof parsed === 'object') {
        return JSON.stringify(parsed, null, 2);
      }
      return raw;
    } catch (err) {
      return raw;
    }
  }

  function valueToText(value) {
    if (value === null || value === undefined) return 'null';
    if (typeof value === 'object') {
      try {
        return JSON.stringify(value, null, 2);
      } catch (err) {
        return String(value);
      }
    }
    if (typeof value === 'string') return prettyMaybeJson(value);
    return String(value);
  }

  function compareSpans(a, b) {
    var at = toBigInt(a && a.start_time_unix_nano);
    var bt = toBigInt(b && b.start_time_unix_nano);
    if (at !== null && bt !== null) {
      if (at < bt) return -1;
      if (at > bt) return 1;
      return 0;
    }
    if (at !== null) return -1;
    if (bt !== null) return 1;
    return 0;
  }

  function spanIsError(span) {
    if (!span) return false;
    if (String(span.status || '').toLowerCase() === 'error') return true;
    return Number(span.status_code) === 2;
  }

  function traceIsError(trace) {
    if (!trace) return false;
    if (String(trace.status || '').toLowerCase() === 'error') return true;
    return Number(trace.error_count) > 0;
  }

  function spanStatusText(span) {
    if (span && span.status) return String(span.status);
    var code = Number(span && span.status_code);
    if (code === 2) return 'error';
    if (code === 1) return 'ok';
    return 'unset';
  }

  function statusBadge(isError, label) {
    if (isError) {
      return '<span class="badge badge-error">' + esc(label || 'error') + '</span>';
    }
    return '<span class="badge badge-ok">' + esc(label || 'ok') + '</span>';
  }

  function logSeverityNumber(log) {
    var n = finiteNumber(log && log.severity_number);
    return n === null ? 0 : n;
  }

  function logSeverityClass(log) {
    var n = logSeverityNumber(log);
    if (n >= 17) return 'is-error';
    if (n >= 13) return 'is-warn';
    if (n >= 5 && n < 9) return 'is-debug';
    if (n > 0 && n < 5) return 'is-trace';
    return 'is-info';
  }

  function logSeverityLabel(log) {
    var text = log && log.severity_text ? String(log.severity_text) : '';
    if (text) return text.toUpperCase();
    var n = logSeverityNumber(log);
    if (n >= 21) return 'FATAL';
    if (n >= 17) return 'ERROR';
    if (n >= 13) return 'WARN';
    if (n >= 9) return 'INFO';
    if (n >= 5) return 'DEBUG';
    if (n >= 1) return 'TRACE';
    return 'LOG';
  }

  function formatLogTime(log) {
    var d = nanosToDate(log && log.time_unix_nano);
    if (!d) return '\u2014';
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds()) + '.' + String(d.getMilliseconds()).padStart(3, '0');
  }

  function formatLogAttributes(attrs) {
    if (!attrs || typeof attrs !== 'object' || Array.isArray(attrs)) return '';
    var keys = Object.keys(attrs).sort();
    if (!keys.length) return '';
    return keys.map(function (key) {
      var value = attrs[key];
      var text = value !== null && typeof value === 'object' ? JSON.stringify(value) : String(value);
      return key + '=' + text;
    }).join(' ');
  }

  function findSpanName(spans, spanId) {
    if (!spanId) return '';
    var list = Array.isArray(spans) ? spans : [];
    for (var i = 0; i < list.length; i++) {
      if (list[i] && String(list[i].span_id || '') === spanId) {
        return String(list[i].name || '');
      }
    }
    return '';
  }

  function renderLogRow(log, spans) {
    log = log || {};
    var spanId = log.span_id ? String(log.span_id) : '';
    var spanName = findSpanName(spans, spanId);
    var spanLabel = spanId ? (spanName || spanId) : 'trace';
    var bodyText = prettyMaybeJson(log.body);
    if (bodyText === '') bodyText = '(empty)';
    var attrsText = formatLogAttributes(log.attributes);
    var d = nanosToDate(log.time_unix_nano);
    var content =
      '<span class="log-time" title="' + esc(d ? formatDateTime(d) : '') + '">' + esc(formatLogTime(log)) + '</span>' +
      '<span class="log-sev ' + logSeverityClass(log) + '">' + esc(logSeverityLabel(log)) + '</span>' +
      '<span class="log-body">' + esc(bodyText) +
        (attrsText ? '<span class="log-attrs">' + esc(attrsText) + '</span>' : '') +
      '</span>' +
      '<span class="log-span' + (spanId ? '' : ' muted') + '" title="' + esc(spanId || 'no span') + '">' + esc(spanLabel) + '</span>';
    if (spanId) {
      return '<button type="button" class="log-row" data-span-id="' + esc(spanId) + '">' + content + '</button>';
    }
    return '<div class="log-row">' + content + '</div>';
  }

  function spanDurationMs(span) {
    var direct = finiteNumber(span && span.duration_ms);
    if (direct !== null && direct >= 0) return direct;
    var s = toBigInt(span && span.start_time_unix_nano);
    var e = toBigInt(span && span.end_time_unix_nano);
    if (s !== null && e !== null && e >= s) {
      return Number(e - s) / 1e6;
    }
    return null;
  }

  function traceDurationMs(trace) {
    var direct = finiteNumber(trace && trace.duration_ms);
    if (direct !== null && direct >= 0) return direct;
    var s = toBigInt(trace && trace.start_time_unix_nano);
    var e = toBigInt(trace && trace.end_time_unix_nano);
    if (s !== null && e !== null && e >= s) {
      return Number(e - s) / 1e6;
    }
    return null;
  }

  function modelsList(trace) {
    if (!trace || !Array.isArray(trace.models)) return [];
    return trace.models.filter(function (m) { return m !== null && m !== undefined && m !== ''; });
  }

  function chipsHtml(models) {
    if (!models.length) return '';
    return '<span class="chips">' + models.map(function (m) {
      return '<span class="chip" title="' + esc(m) + '">' + esc(m) + '</span>';
    }).join('') + '</span>';
  }

  function errorMessage(err) {
    if (!err) return 'Unknown error';
    return err.message ? err.message : String(err);
  }

  /* ---------- API ---------- */

  function fetchJson(path) {
    return fetch(path, {
      headers: { Accept: 'application/json' },
      cache: 'no-store'
    }).then(function (res) {
      return res.text().then(function (text) {
        var data = null;
        if (text) {
          try {
            data = JSON.parse(text);
          } catch (err) {
            if (res.ok) throw new Error('Invalid JSON response from ' + path);
          }
        }
        if (!res.ok) {
          var msg = data && data.error ? data.error : 'Request failed (' + res.status + ')';
          throw new Error(msg);
        }
        return data;
      });
    }).catch(function (err) {
      if (err && err.name === 'TypeError') {
        throw new Error('Network error: could not reach the BloodTrace API');
      }
      throw err;
    });
  }

  /* ---------- Stats ---------- */

  function renderStats() {
    if (!els.statsGrid) return;

    if (state.statsError && !state.stats) {
      els.statsGrid.innerHTML =
        '<div class="error-banner" style="grid-column: 1 / -1; margin-bottom: 0">' +
          '<span>Could not load stats: ' + esc(state.statsError) + '</span>' +
          '<button type="button" class="btn" data-action="retry-stats">Retry</button>' +
        '</div>';
      els.modelsBreakdown.innerHTML = '';
      return;
    }

    if (!state.stats) {
      els.statsGrid.innerHTML =
        '<div class="skeleton skeleton-card"></div>' +
        '<div class="skeleton skeleton-card"></div>' +
        '<div class="skeleton skeleton-card"></div>' +
        '<div class="skeleton skeleton-card"></div>' +
        '<div class="skeleton skeleton-card"></div>';
      els.modelsBreakdown.innerHTML = '';
      return;
    }

    var s = state.stats;
    var errorSpans = Number(s.error_span_count) || 0;
    var errorTraces = Number(s.error_trace_count) || 0;

    var html = '';
    if (state.statsError) {
      html += '<div class="error-banner" style="grid-column: 1 / -1">' +
        '<span>Stats refresh failed: ' + esc(state.statsError) + '</span>' +
        '<button type="button" class="btn" data-action="retry-stats">Retry</button>' +
      '</div>';
    }

    html +=
      '<div class="stat-card">' +
        '<div class="stat-label">Traces</div>' +
        '<div class="stat-value">' + esc(formatInt(s.trace_count)) + '</div>' +
        '<div class="stat-sub">' + esc(formatInt(errorTraces)) + ' error trace' + (errorTraces === 1 ? '' : 's') + '</div>' +
      '</div>' +
      '<div class="stat-card">' +
        '<div class="stat-label">Spans</div>' +
        '<div class="stat-value">' + esc(formatInt(s.span_count)) + '</div>' +
        '<div class="stat-sub">' + esc(formatInt(errorSpans)) + ' error span' + (errorSpans === 1 ? '' : 's') + '</div>' +
      '</div>' +
      '<div class="stat-card is-cost">' +
        '<div class="stat-label">Total cost</div>' +
        '<div class="stat-value" title="' + esc(costTitle(s.total_cost_usd)) + '">' + esc(formatCost(s.total_cost_usd)) + '</div>' +
        '<div class="stat-sub">USD across all spans</div>' +
      '</div>' +
      '<div class="stat-card">' +
        '<div class="stat-label">Total tokens</div>' +
        '<div class="stat-value">' + esc(formatInt(s.total_tokens)) + '</div>' +
        '<div class="stat-sub">' + esc(formatInt(s.prompt_tokens)) + ' prompt &middot; ' + esc(formatInt(s.completion_tokens)) + ' completion</div>' +
      '</div>' +
      '<div class="stat-card is-error' + (errorSpans > 0 ? ' has-errors' : '') + '">' +
        '<div class="stat-label">Errors</div>' +
        '<div class="stat-value">' + esc(formatInt(errorSpans)) + '</div>' +
        '<div class="stat-sub">' + esc(formatInt(errorTraces)) + ' error trace' + (errorTraces === 1 ? '' : 's') + '</div>' +
      '</div>';

    els.statsGrid.innerHTML = html;

    var models = Array.isArray(s.models) ? s.models.filter(function (m) { return m && m.model; }) : [];
    if (!models.length) {
      els.modelsBreakdown.innerHTML = '';
      return;
    }

    var rows = models.map(function (m) {
      return '<tr>' +
        '<td class="model-name">' + esc(m.model) + '</td>' +
        '<td class="num">' + esc(formatInt(m.span_count)) + '</td>' +
        '<td class="num">' + esc(formatInt(m.total_tokens)) + '</td>' +
        '<td class="num cost-cell" title="' + esc(costTitle(m.cost_usd)) + '">' + esc(formatCost(m.cost_usd)) + '</td>' +
      '</tr>';
    }).join('');

    els.modelsBreakdown.innerHTML =
      '<div class="models-panel">' +
        '<div class="models-head">' +
          '<h3>Models</h3>' +
          '<span class="muted small">' + esc(models.length) + ' model' + (models.length === 1 ? '' : 's') + '</span>' +
        '</div>' +
        '<div class="table-wrap">' +
          '<table class="data-table">' +
            '<thead><tr>' +
              '<th>Model</th>' +
              '<th class="num">Spans</th>' +
              '<th class="num">Tokens</th>' +
              '<th class="num">Cost</th>' +
            '</tr></thead>' +
            '<tbody>' + rows + '</tbody>' +
          '</table>' +
        '</div>' +
      '</div>';
  }

  /* ---------- Trace list ---------- */

  function renderTracesMeta() {
    if (!els.tracesMeta) return;
    if (state.tracesLoading && !state.traces.length) {
      els.tracesMeta.textContent = 'Loading\u2026';
      return;
    }
    if (state.tracesError && !state.traces.length) {
      els.tracesMeta.textContent = 'Unavailable';
      return;
    }
    var shown = state.traces.length;
    var total = state.tracesTotal;
    if (!total && !shown) {
      els.tracesMeta.textContent = state.search ? 'No matches' : '0 traces';
      return;
    }
    var label = shown < total
      ? 'Showing ' + shown.toLocaleString('en-US') + ' of ' + total.toLocaleString('en-US')
      : total.toLocaleString('en-US');
    els.tracesMeta.textContent = state.search
      ? label + ' match' + (total === 1 ? '' : 'es')
      : label + ' trace' + (total === 1 ? '' : 's');
  }

  function renderTraces() {
    if (!els.traceList) return;
    renderTracesMeta();

    var search = state.search.trim();
    var metaHtml = '';

    if (state.tracesError && state.traces.length) {
      metaHtml += '<div class="error-banner">' +
        '<span>Refresh failed: ' + esc(state.tracesError) + '</span>' +
        '<button type="button" class="btn" data-action="retry-traces">Retry</button>' +
      '</div>';
    }

    if (state.tracesLoading && !state.traces.length) {
      els.traceList.innerHTML =
        '<div class="loading-state"><div class="spinner" aria-hidden="true"></div><span>Loading traces\u2026</span></div>';
      return;
    }

    if (state.tracesError && !state.traces.length) {
      els.traceList.innerHTML =
        '<div class="error-state">' +
          '<strong>Could not load traces</strong>' +
          '<span>' + esc(state.tracesError) + '</span>' +
          '<button type="button" class="btn" data-action="retry-traces">Retry</button>' +
        '</div>';
      return;
    }

    if (!state.traces.length) {
      if (search) {
        els.traceList.innerHTML =
          '<div class="empty-state">' +
            '<div class="empty-icon" aria-hidden="true">&#x2315;</div>' +
            '<strong>No traces match your search</strong>' +
            '<p>No results for &ldquo;' + esc(search) + '&rdquo;.</p>' +
            '<button type="button" class="btn" data-action="clear-search">Clear search</button>' +
          '</div>';
      } else {
        els.traceList.innerHTML =
          '<div class="empty-state">' +
            '<div class="empty-icon" aria-hidden="true">&#x25CB;</div>' +
            '<strong>No traces yet</strong>' +
            '<p>Send OpenTelemetry / OpenInference traces via OTLP/HTTP to:</p>' +
            '<code class="endpoint">POST /v1/traces</code>' +
            '<p class="small">Accepts JSON or protobuf. Spans and computed cost will appear here.</p>' +
            '<p class="small">Send correlated application logs to <code>POST /v1/logs</code>.</p>' +
          '</div>';
      }
      return;
    }

    var items = state.traces.map(function (trace) {
      trace = trace || {};
      var traceId = trace.trace_id ? String(trace.trace_id) : '';
      var isError = traceIsError(trace);
      var selected = traceId !== '' && traceId === state.selectedTraceId;
      var models = modelsList(trace);
      var startDate = traceStartDate(trace);
      var timeLabel = formatShortTime(startDate);
      var timeTitle = trace.start_time_iso ? String(trace.start_time_iso) : (startDate ? startDate.toISOString() : '');
      var spanCount = finiteNumber(trace.span_count);
      var errorCount = finiteNumber(trace.error_count) || 0;
      var totalTokens = finiteNumber(trace.total_tokens);
      var duration = traceDurationMs(trace);

      return '<button type="button" class="trace-item' +
        (selected ? ' is-selected' : '') +
        (isError ? ' is-error' : '') +
        '" data-trace-id="' + esc(traceId) + '" aria-pressed="' + (selected ? 'true' : 'false') + '">' +
        '<span class="trace-row-top">' +
          '<span class="status-dot' + (isError ? ' error' : '') + '" title="' + (isError ? 'Error' : 'OK') + '"></span>' +
          '<span class="trace-name" title="' + esc(trace.root_name || '(unnamed)') + '">' + esc(trace.root_name || '(unnamed)') + '</span>' +
          '<span class="trace-cost" title="' + esc(costTitle(trace.cost_usd)) + '">' + esc(formatCost(trace.cost_usd)) + '</span>' +
        '</span>' +
        '<span class="trace-row-mid">' +
          '<span class="trace-service" title="' + esc(trace.service_name || '') + '">' + esc(trace.service_name || 'unknown_service') + '</span>' +
          '<span class="trace-time" title="' + esc(timeTitle) + '">' + esc(timeLabel) + '</span>' +
        '</span>' +
        '<span class="trace-row-meta">' +
          '<span class="meta-item">' + esc(spanCount === null ? '\u2014' : formatInt(spanCount)) + ' span' + (spanCount === 1 ? '' : 's') + '</span>' +
          '<span class="meta-item">' + esc(formatDuration(duration)) + '</span>' +
          '<span class="meta-item">' + esc(totalTokens === null ? '\u2014' : formatInt(totalTokens) + ' tok') + '</span>' +
          (errorCount > 0 ? '<span class="badge badge-error">' + esc(formatInt(errorCount)) + ' error' + (errorCount === 1 ? '' : 's') + '</span>' : '') +
          (isError && errorCount === 0 ? '<span class="badge badge-error">error</span>' : '') +
          chipsHtml(models) +
        '</span>' +
      '</button>';
    }).join('');

    els.traceList.innerHTML =
      metaHtml +
      items +
      (state.tracesTotal > state.traces.length
        ? '<div class="list-footer">Showing ' + esc(state.traces.length) + ' of ' + esc(state.tracesTotal) + ' traces. Narrow with search to find older traces.</div>'
        : '');
  }

  /* ---------- Span tree / timeline ---------- */

  function buildSpanTree(spans) {
    var byId = new Map();
    var list = Array.isArray(spans) ? spans : [];
    for (var i = 0; i < list.length; i++) {
      var span = list[i];
      if (span && typeof span === 'object' && span.span_id) {
        if (!byId.has(span.span_id)) byId.set(span.span_id, span);
      }
    }
    var unique = Array.from(byId.values());
    var children = new Map();
    var roots = [];
    unique.forEach(function (span) {
      var pid = span.parent_span_id;
      if (pid && pid !== span.span_id && byId.has(pid)) {
        if (!children.has(pid)) children.set(pid, []);
        children.get(pid).push(span);
      } else {
        roots.push(span);
      }
    });

    var ordered = [];
    var visited = new Set();

    function walk(span, depth) {
      if (visited.has(span.span_id)) return;
      visited.add(span.span_id);
      ordered.push({ span: span, depth: depth });
      var kids = children.get(span.span_id);
      if (kids) {
        kids.slice().sort(compareSpans).forEach(function (kid) {
          walk(kid, depth + 1);
        });
      }
    }

    roots.sort(compareSpans).forEach(function (root) { walk(root, 0); });
    // Spans in a parent cycle or otherwise unreachable are shown as roots too.
    unique.filter(function (span) { return !visited.has(span.span_id); })
      .sort(compareSpans)
      .forEach(function (span) { walk(span, 0); });

    return ordered;
  }

  function buildTimelineModel(trace, spans) {
    var start = toBigInt(trace && trace.start_time_unix_nano);
    var end = toBigInt(trace && trace.end_time_unix_nano);
    var ranges = new Map();
    var list = Array.isArray(spans) ? spans : [];

    list.forEach(function (span) {
      if (!span || typeof span !== 'object') return;
      var s = toBigInt(span.start_time_unix_nano);
      var e = toBigInt(span.end_time_unix_nano);
      var durMs = spanDurationMs(span);
      var durNs = durMs !== null && durMs >= 0 ? BigInt(Math.round(durMs * 1e6)) : null;
      if (s !== null && e === null && durNs !== null) e = s + durNs;
      if (e !== null && s === null && durNs !== null) s = e - durNs;
      if (s !== null && e !== null && e < s) e = s;
      if (span.span_id) ranges.set(span.span_id, { s: s, e: e });
      if (s !== null && (start === null || s < start)) start = s;
      if (e !== null && (end === null || e > end)) end = e;
    });

    if (start === null) start = 0n;
    if (end === null || end <= start) {
      var traceDur = traceDurationMs(trace);
      if (traceDur !== null && traceDur > 0) {
        end = start + BigInt(Math.round(traceDur * 1e6));
      } else {
        end = start + 1n;
      }
    }

    return {
      start: start,
      end: end,
      total: end - start,
      ranges: ranges
    };
  }

  function timelineGeometry(model, span) {
    var range = span && span.span_id ? model.ranges.get(span.span_id) : null;
    var s = range && range.s !== null ? range.s : model.start;
    var e = range && range.e !== null ? range.e : s;
    if (e < s) e = s;
    var total = model.total > 0n ? model.total : 1n;
    var leftNs = s - model.start;
    if (leftNs < 0n) leftNs = 0n;
    if (leftNs > total) leftNs = total;
    var durNs = e - s;
    if (durNs < 0n) durNs = 0n;
    if (durNs > total) durNs = total;

    var left = Number((leftNs * 10000n) / total) / 100;
    var width = Number((durNs * 10000n) / total) / 100;

    if (left > 99.7) left = 99.7;
    if (left < 0) left = 0;
    width = Math.max(0.4, Math.min(width, 100 - left));
    return { left: left.toFixed(3), width: width.toFixed(3) };
  }

  /* ---------- Trace detail ---------- */

  function pickDefaultSpan(spans) {
    var tree = buildSpanTree(spans);
    return tree.length ? tree[0].span : null;
  }

  function renderTraceDetail() {
    var detail = state.traceDetail;
    var trace = detail && detail.trace ? detail.trace : {};
    var spans = detail && Array.isArray(detail.spans) ? detail.spans : [];
    var logs = detail && Array.isArray(detail.logs) ? detail.logs : [];
    var isError = traceIsError(trace);
    var startDate = traceStartDate(trace);
    var duration = traceDurationMs(trace);
    var models = modelsList(trace);
    var errorCount = finiteNumber(trace.error_count) || 0;
    var spanCount = finiteNumber(trace.span_count);
    if (spanCount === null) spanCount = spans.length;

    var html = '<div class="detail-inner">';

    if (state.detailError) {
      html += '<div class="error-banner">' +
        '<span>Refresh failed: ' + esc(state.detailError) + '</span>' +
        '<button type="button" class="btn" data-action="retry-detail">Retry</button>' +
      '</div>';
    }

    html +=
      '<div class="detail-head">' +
        '<div class="detail-title-row">' +
          '<h2 class="detail-title">' + esc(trace.root_name || 'Trace') + '</h2>' +
          statusBadge(isError, isError ? 'error' : 'ok') +
        '</div>' +
        '<div class="detail-sub">' +
          '<span>' + esc(trace.service_name || 'unknown_service') + '</span>' +
          '<span>&middot;</span>' +
          '<span class="mono" title="Trace ID">' + esc(trace.trace_id || '') + '</span>' +
          '<span>&middot;</span>' +
          '<span>' + esc(formatDateTime(startDate)) + '</span>' +
        '</div>' +
      '</div>' +
      '<div class="summary-grid">' +
        '<div class="summary-stat">' +
          '<span class="s-label">Duration</span>' +
          '<span class="s-value">' + esc(formatDuration(duration)) + '</span>' +
        '</div>' +
        '<div class="summary-stat">' +
          '<span class="s-label">Spans</span>' +
          '<span class="s-value">' + esc(formatInt(spanCount)) + '</span>' +
          '<span class="s-sub">' + esc(formatInt(errorCount)) + ' error' + (errorCount === 1 ? '' : 's') + '</span>' +
        '</div>' +
        '<div class="summary-stat">' +
          '<span class="s-label">Tokens</span>' +
          '<span class="s-value">' + esc(formatInt(trace.total_tokens)) + '</span>' +
          '<span class="s-sub">' + esc(formatInt(trace.prompt_tokens)) + ' prompt &middot; ' + esc(formatInt(trace.completion_tokens)) + ' completion' + (finiteNumber(trace.cached_input_tokens) > 0 ? ' &middot; ' + esc(formatInt(trace.cached_input_tokens)) + ' cached' : '') + (finiteNumber(trace.cache_write_tokens) > 0 ? ' &middot; ' + esc(formatInt(trace.cache_write_tokens)) + ' cache write' : '') + '</span>' +
        '</div>' +
        '<div class="summary-stat is-cost">' +
          '<span class="s-label">Cost</span>' +
          '<span class="s-value" title="' + esc(costTitle(trace.cost_usd)) + '">' + esc(formatCost(trace.cost_usd)) + '</span>' +
          '<span class="s-sub">USD (sum of spans)</span>' +
        '</div>' +
      '</div>' +
      '<div class="trace-meta-line">' +
        (trace.session_id
          ? '<span><span class="meta-label">Session</span> <span class="meta-value">' + esc(trace.session_id) + '</span></span>'
          : '') +
        '<span><span class="meta-label">Models</span> ' + (models.length ? chipsHtml(models) : '<span class="meta-value">&mdash;</span>') + '</span>' +
        '<span><span class="meta-label">Logs</span> <span class="meta-value">' + esc(formatInt(logs.length)) + '</span></span>' +
        '<span><span class="meta-label">Status</span> <span class="meta-value">' + esc(isError ? 'error' : 'ok') + '</span></span>' +
      '</div>';

    var tree = buildSpanTree(spans);
    var timeline = buildTimelineModel(trace, spans);

    var rows = tree.map(function (item) {
      var span = item.span;
      var isSel = span.span_id === state.selectedSpanId;
      var err = spanIsError(span);
      var geom = timelineGeometry(timeline, span);
      var dur = spanDurationMs(span);
      var depth = Math.min(item.depth, 14);
      var spanKind = span.span_kind ? String(span.span_kind) : '';
      var model = span.model ? String(span.model) : '';

      return '<button type="button" class="span-row' +
        (isSel ? ' is-selected' : '') +
        (err ? ' is-error' : '') +
        '" data-span-id="' + esc(span.span_id) + '" role="treeitem" aria-selected="' + (isSel ? 'true' : 'false') + '" style="--depth:' + depth + '">' +
        '<span class="span-main">' +
          '<span class="status-dot' + (err ? ' error' : '') + '" title="' + (err ? 'Error' : 'OK') + '"></span>' +
          '<span class="span-name" title="' + esc(span.name || '(unnamed span)') + '">' + esc(span.name || '(unnamed span)') + '</span>' +
          (spanKind || model
            ? '<span class="span-badges">' +
                (spanKind ? '<span class="span-kind">' + esc(spanKind) + '</span>' : '') +
              '</span>'
            : '') +
        '</span>' +
        '<span class="span-timeline" title="Offset ' + esc(geom.left) + '% &middot; width ' + esc(geom.width) + '%">' +
          '<span class="timeline-track">' +
            '<span class="timeline-bar" style="left:' + geom.left + '%;width:' + geom.width + '%"></span>' +
          '</span>' +
        '</span>' +
        '<span class="span-duration">' + esc(formatDuration(dur)) + '</span>' +
        '<span class="span-cost" title="' + esc(costTitle(span.cost_usd)) + '">' + esc(formatCost(span.cost_usd)) + '</span>' +
      '</button>';
    }).join('');

    html +=
      '<div class="detail-grid">' +
        '<section class="tree-panel" aria-label="Span tree">' +
          '<div class="section-head">' +
            '<h3>Spans</h3>' +
            '<span class="muted small">' + esc(tree.length) + ' span' + (tree.length === 1 ? '' : 's') + ' &middot; timeline</span>' +
          '</div>' +
          (tree.length
            ? '<div class="tree-scroll"><div class="span-tree-inner">' +
                '<div class="tree-head">' +
                  '<span>Span</span>' +
                  '<span>Timeline</span>' +
                  '<span class="th-right">Duration</span>' +
                  '<span class="th-right">Cost</span>' +
                '</div>' +
                '<div class="span-tree" role="tree">' + rows + '</div>' +
              '</div></div>'
            : '<div class="empty-state"><span>This trace has no spans.</span></div>') +
        '</section>' +
        '<section class="span-panel" aria-label="Span detail">' +
          renderSpanInspector(spans, logs) +
        '</section>' +
      '</div>';

    if (logs.length) {
      html += '<section class="logs-panel" aria-label="Correlated logs">' +
        '<div class="section-head">' +
          '<h3>Logs</h3>' +
          '<span class="muted small">' + esc(formatInt(logs.length)) + ' correlated log' + (logs.length === 1 ? '' : 's') + '</span>' +
        '</div>' +
        '<div class="log-list">' +
          logs.map(function (log) { return renderLogRow(log, spans); }).join('') +
        '</div>' +
      '</section>';
    }

    html += '</div>';
    return html;
  }

  function renderSpanInspector(spans, logs) {
    var list = Array.isArray(spans) ? spans : [];
    var span = null;
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].span_id === state.selectedSpanId) {
        span = list[i];
        break;
      }
    }
    if (!span) {
      return '<div class="inspector-empty">' +
        '<strong>Select a span</strong>' +
        '<span>Click a span in the tree to inspect its timing, tokens, cost, and attributes.</span>' +
      '</div>';
    }

    var attrs = span.attributes && typeof span.attributes === 'object' ? span.attributes : {};
    var attrKeys = Object.keys(attrs).sort();
    var err = spanIsError(span);
    var statusText = spanStatusText(span);
    var dur = spanDurationMs(span);
    var startDate = nanosToDate(span.start_time_unix_nano);
    var endDate = nanosToDate(span.end_time_unix_nano);
    var hasInput = hasOwn(attrs, 'input.value');
    var hasOutput = hasOwn(attrs, 'output.value');
    var inputText = hasInput ? prettyMaybeJson(attrs['input.value']) : '';
    var outputText = hasOutput ? prettyMaybeJson(attrs['output.value']) : '';
    var inputMime = hasOwn(attrs, 'input.mime_type') ? attrs['input.mime_type'] : '';
    var outputMime = hasOwn(attrs, 'output.mime_type') ? attrs['output.mime_type'] : '';
    var spanKind = span.span_kind || '';
    var sessionId = span.session_id;

    var html = '<div class="inspector-head">' +
      '<div class="inspector-title-row">' +
        '<span class="status-dot' + (err ? ' error' : '') + '"></span>' +
        '<span class="inspector-title">' + esc(span.name || '(unnamed span)') + '</span>' +
        statusBadge(err, statusText) +
        (spanKind ? '<span class="badge badge-kind">' + esc(spanKind) + '</span>' : '') +
      '</div>' +
      '<div class="inspector-sub">' +
        '<span>' + esc(span.service_name || 'unknown_service') + '</span>' +
        '<span class="mono">' + esc(span.span_id || '') + '</span>' +
      '</div>' +
    '</div>';

    html += '<div class="inspector-section">' +
      '<h4>Usage &amp; cost</h4>' +
      '<div class="usage-grid">' +
        '<div class="usage-card"><span class="u-label">Prompt</span><span class="u-value">' + esc(formatInt(span.prompt_tokens)) + '</span></div>' +
        '<div class="usage-card"><span class="u-label">Cached input</span><span class="u-value">' + esc(formatInt(span.cached_input_tokens)) + '</span></div>' +
        '<div class="usage-card"><span class="u-label">Cache write</span><span class="u-value">' + esc(formatInt(span.cache_write_tokens)) + '</span></div>' +
        '<div class="usage-card"><span class="u-label">Completion</span><span class="u-value">' + esc(formatInt(span.completion_tokens)) + '</span></div>' +
        '<div class="usage-card"><span class="u-label">Total tokens</span><span class="u-value">' + esc(formatInt(span.total_tokens)) + '</span></div>' +
        '<div class="usage-card is-cost"><span class="u-label">Cost</span><span class="u-value" title="' + esc(costTitle(span.cost_usd)) + '">' + esc(formatCost(span.cost_usd)) + '</span></div>' +
      '</div>' +
    '</div>';

    var statusCode = finiteNumber(span.status_code);
    var statusDetail = statusText + (statusCode !== null ? ' (code ' + statusCode + ')' : '');
    var kv = '';
    kv += kvItem('Status', statusDetail);
    kv += kvItem('Duration', formatDuration(dur));
    kv += kvItem('Started', formatDateTime(startDate), true);
    kv += kvItem('Ended', formatDateTime(endDate), true);
    kv += kvItem('Service', span.service_name || 'unknown_service');
    kv += kvItem('Kind', span.kind || '\u2014');
    kv += kvItem('Span kind', spanKind || '\u2014');
    kv += kvItem('Model', span.model || '\u2014', true);
    kv += kvItem('Provider', span.provider || '\u2014');
    kv += kvItem('Span ID', span.span_id || '\u2014', true);
    kv += kvItem('Parent span ID', span.parent_span_id || '\u2014', true);
    if (sessionId) kv += kvItem('Session ID', sessionId, true);
    if (span.status_message) kv += kvItem('Status message', span.status_message, true, true);

    html += '<div class="inspector-section">' +
      '<h4>Timing &amp; status</h4>' +
      '<dl class="kv-grid">' + kv + '</dl>' +
    '</div>';

    html += '<div class="inspector-section">' +
      '<div class="io-head"><h4>Input</h4>' + (inputMime ? '<span class="io-mime">' + esc(inputMime) + '</span>' : '') + '</div>' +
      (hasInput
        ? '<pre class="pre-block">' + esc(inputText === '' ? '(empty)' : inputText) + '</pre>'
        : '<div class="muted small">No input.value attribute recorded.</div>') +
    '</div>';

    html += '<div class="inspector-section">' +
      '<div class="io-head"><h4>Output</h4>' + (outputMime ? '<span class="io-mime">' + esc(outputMime) + '</span>' : '') + '</div>' +
      (hasOutput
        ? '<pre class="pre-block">' + esc(outputText === '' ? '(empty)' : outputText) + '</pre>'
        : '<div class="muted small">No output.value attribute recorded.</div>') +
    '</div>';

    var spanLogs = (Array.isArray(logs) ? logs : []).filter(function (log) {
      return log && log.span_id && String(log.span_id) === String(span.span_id);
    });
    if (spanLogs.length) {
      html += '<div class="inspector-section">' +
        '<div class="io-head"><h4>Logs</h4><span class="muted small">' + esc(spanLogs.length) + '</span></div>' +
        '<div class="log-list compact">' +
          spanLogs.map(function (log) { return renderLogRow(log, spans); }).join('') +
        '</div>' +
      '</div>';
    }

    var attrRows = attrKeys.map(function (key) {
      var value = attrs[key];
      var isNull = value === null || value === undefined;
      var text = isNull ? 'null' : valueToText(value);
      return '<tr>' +
        '<td class="attr-key">' + esc(key) + '</td>' +
        '<td class="attr-value' + (isNull ? ' is-null' : '') + '">' + esc(text) + '</td>' +
      '</tr>';
    }).join('');

    html += '<div class="inspector-section">' +
      '<div class="io-head"><h4>Attributes</h4><span class="muted small">' + esc(attrKeys.length) + '</span></div>' +
      (attrKeys.length
        ? '<div class="table-wrap"><table class="attrs-table">' +
            '<thead><tr><th>Key</th><th>Value</th></tr></thead>' +
            '<tbody>' + attrRows + '</tbody>' +
          '</table></div>'
        : '<div class="muted small">No attributes recorded.</div>') +
    '</div>';

    return html;
  }

  function kvItem(label, value, mono, wide) {
    return '<div class="kv-item' + (wide ? ' wide' : '') + '">' +
      '<dt class="kv-label">' + esc(label) + '</dt>' +
      '<dd class="kv-value' + (mono ? ' mono' : '') + '">' + esc(value) + '</dd>' +
    '</div>';
  }

  function renderDetail() {
    if (!els.detailContent) return;

    if (!state.selectedTraceId) {
      els.detailContent.innerHTML =
        '<div class="placeholder">' +
          '<div class="placeholder-icon" aria-hidden="true">&#x2261;</div>' +
          '<strong>Select a trace</strong>' +
          '<p>Choose a trace from the list to see its span tree, timeline, tokens, cost, and span details.</p>' +
        '</div>';
      return;
    }

    if (!state.traceDetail) {
      if (state.detailLoading) {
        els.detailContent.innerHTML =
          '<div class="loading-state"><div class="spinner" aria-hidden="true"></div><span>Loading trace\u2026</span></div>';
        return;
      }
      if (state.detailError) {
        els.detailContent.innerHTML =
          '<div class="error-state">' +
            '<strong>Could not load trace</strong>' +
            '<span>' + esc(state.detailError) + '</span>' +
            '<button type="button" class="btn" data-action="retry-detail">Retry</button>' +
          '</div>';
        return;
      }
      els.detailContent.innerHTML =
        '<div class="placeholder"><strong>Select a trace</strong></div>';
      return;
    }

    els.detailContent.innerHTML = renderTraceDetail();
  }

  /* ---------- Data loading ---------- */

  function loadStats(opts) {
    opts = opts || {};
    var seq = ++state.statsSeq;
    state.statsLoading = true;
    if (!state.stats) renderStats();

    return fetchJson('/api/stats').then(function (data) {
      if (seq !== state.statsSeq) return;
      state.stats = data && typeof data === 'object' ? data : {};
      state.statsError = null;
    }).catch(function (err) {
      if (seq !== state.statsSeq) return;
      state.statsError = errorMessage(err);
    }).finally(function () {
      if (seq !== state.statsSeq) return;
      state.statsLoading = false;
      renderStats();
    });
  }

  function loadTraces(opts) {
    opts = opts || {};
    var seq = ++state.tracesSeq;
    state.tracesLoading = true;
    if (!state.traces.length) renderTraces();

    var params = new URLSearchParams();
    params.set('limit', String(TRACE_LIMIT));
    var search = state.search.trim();
    if (search) params.set('search', search);

    return fetchJson('/api/traces?' + params.toString()).then(function (data) {
      if (seq !== state.tracesSeq) return;
      state.traces = data && Array.isArray(data.traces) ? data.traces : [];
      var total = data ? finiteNumber(data.total) : null;
      state.tracesTotal = total !== null ? total : state.traces.length;
      state.tracesError = null;
    }).catch(function (err) {
      if (seq !== state.tracesSeq) return;
      state.tracesError = errorMessage(err);
    }).finally(function () {
      if (seq !== state.tracesSeq) return;
      state.tracesLoading = false;
      renderTraces();
    });
  }

  function loadDetail(traceId, opts) {
    opts = opts || {};
    if (!traceId) return Promise.resolve();
    var seq = ++state.detailSeq;
    state.detailLoading = true;
    state.detailError = null;
    if (!state.traceDetail) renderDetail();

    return fetchJson('/api/traces/' + encodeURIComponent(traceId)).then(function (data) {
      if (seq !== state.detailSeq || state.selectedTraceId !== traceId) return;
      state.traceDetail = {
        trace: data && data.trace && typeof data.trace === 'object' ? data.trace : {},
        spans: data && Array.isArray(data.spans) ? data.spans : [],
        logs: data && Array.isArray(data.logs) ? data.logs : []
      };
      var spans = state.traceDetail.spans;
      var stillThere = state.selectedSpanId && spans.some(function (s) {
        return s && s.span_id === state.selectedSpanId;
      });
      if (!stillThere) {
        var def = pickDefaultSpan(spans);
        state.selectedSpanId = def ? def.span_id : null;
      }
      state.detailError = null;
    }).catch(function (err) {
      if (seq !== state.detailSeq || state.selectedTraceId !== traceId) return;
      state.detailError = errorMessage(err);
    }).finally(function () {
      if (seq !== state.detailSeq || state.selectedTraceId !== traceId) return;
      state.detailLoading = false;
      renderDetail();
    });
  }

  function refreshAll(opts) {
    var tasks = [loadStats(opts), loadTraces(opts)];
    if (state.selectedTraceId) {
      tasks.push(loadDetail(state.selectedTraceId, opts));
    }
    return Promise.all(tasks);
  }

  function manualRefresh() {
    if (!els.refreshBtn) return;
    if (els.refreshBtn.disabled) return;
    els.refreshBtn.disabled = true;
    els.refreshBtn.classList.add('is-loading');
    refreshAll({}).finally(function () {
      els.refreshBtn.disabled = false;
      els.refreshBtn.classList.remove('is-loading');
    });
  }

  function setAutoRefresh(enabled) {
    state.autoRefresh = !!enabled;
    if (state.autoRefreshTimer) {
      clearInterval(state.autoRefreshTimer);
      state.autoRefreshTimer = null;
    }
    if (state.autoRefresh) {
      state.autoRefreshTimer = setInterval(function () {
        if (document.hidden) return;
        refreshAll({ silent: true });
      }, AUTO_REFRESH_MS);
    }
  }

  /* ---------- Interactions ---------- */

  function selectTrace(traceId) {
    if (!traceId) return;
    if (traceId === state.selectedTraceId && state.traceDetail) return;
    state.selectedTraceId = traceId;
    state.selectedSpanId = null;
    state.traceDetail = null;
    state.detailError = null;
    state.detailLoading = true;
    state.detailSeq++;
    renderTraces();
    renderDetail();
    loadDetail(traceId, {});

    if (window.matchMedia && window.matchMedia('(max-width: 980px)').matches) {
      els.detailPane.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  function selectSpan(spanId) {
    if (!spanId) return;
    if (state.selectedSpanId === spanId) return;
    state.selectedSpanId = spanId;
    if (state.traceDetail) renderDetail();
  }

  function updateSearchClear() {
    if (els.searchClear) {
      els.searchClear.hidden = !els.searchInput.value;
    }
  }

  function onSearchInput() {
    state.search = els.searchInput.value;
    updateSearchClear();
    if (state.searchTimer) clearTimeout(state.searchTimer);
    state.searchTimer = setTimeout(function () {
      state.searchTimer = null;
      loadTraces({});
    }, SEARCH_DEBOUNCE_MS);
  }

  function clearSearch() {
    if (state.searchTimer) {
      clearTimeout(state.searchTimer);
      state.searchTimer = null;
    }
    els.searchInput.value = '';
    state.search = '';
    updateSearchClear();
    loadTraces({});
    els.searchInput.focus();
  }

  function bindEvents() {
    els.refreshBtn.addEventListener('click', manualRefresh);

    els.autoRefresh.addEventListener('change', function () {
      setAutoRefresh(els.autoRefresh.checked);
    });

    els.searchInput.addEventListener('input', onSearchInput);
    els.searchClear.addEventListener('click', clearSearch);

    els.traceList.addEventListener('click', function (event) {
      var target = event.target.closest('[data-trace-id]');
      if (!target) return;
      selectTrace(target.getAttribute('data-trace-id'));
    });

    els.detailContent.addEventListener('click', function (event) {
      var action = event.target.closest('[data-action]');
      if (action) return;
      var target = event.target.closest('[data-span-id]');
      if (!target) return;
      selectSpan(target.getAttribute('data-span-id'));
    });

    document.addEventListener('click', function (event) {
      var actionEl = event.target.closest('[data-action]');
      if (!actionEl) return;
      var action = actionEl.getAttribute('data-action');
      if (action === 'retry-stats') {
        loadStats({});
      } else if (action === 'retry-traces') {
        loadTraces({});
      } else if (action === 'retry-detail') {
        if (state.selectedTraceId) loadDetail(state.selectedTraceId, {});
      } else if (action === 'clear-search') {
        clearSearch();
      }
    });

    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && document.activeElement === els.searchInput && els.searchInput.value) {
        clearSearch();
      }
    });
  }

  function init() {
    els = {
      statsGrid: document.getElementById('stats-grid'),
      modelsBreakdown: document.getElementById('models-breakdown'),
      tracesMeta: document.getElementById('traces-meta'),
      searchInput: document.getElementById('search-input'),
      searchClear: document.getElementById('search-clear'),
      traceList: document.getElementById('trace-list'),
      detailPane: document.getElementById('detail-pane'),
      detailContent: document.getElementById('detail-content'),
      refreshBtn: document.getElementById('refresh-btn'),
      autoRefresh: document.getElementById('auto-refresh')
    };

    bindEvents();
    updateSearchClear();
    renderStats();
    renderTraces();
    renderDetail();
    refreshAll({});
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
