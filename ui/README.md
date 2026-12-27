# BloodTrace UI

A dependency-free, static web UI for BloodTrace. It is plain HTML, CSS, and vanilla JavaScript — no build step, no framework, and no external CDN or network dependencies. Everything is self-contained in four files:

- `index.html` — page shell and static controls
- `styles.css` — responsive dark theme
- `app.js` — data fetching, rendering, and interactions
- `README.md` — this file

## Running

The BloodTrace server serves this directory at `/` and exposes the API under `/api/*`:

```sh
# from the repository root, after building server/bloodtrace
./server/bloodtrace --port 6006 --db bloodtrace.db --ui-dir ui
```

Open <http://127.0.0.1:6006/>.

By default the server looks for `ui` in the current directory, so `--ui-dir ui` is only needed if you start the server from somewhere else. The UI fetches same-origin paths (`/api/stats`, `/api/traces`, `/api/traces/{trace_id}`), so it should be served by the BloodTrace server (or behind a proxy that forwards `/api/*` to it). No separate static server or build command is required.

## Features

- **Stats cards** from `GET /api/stats`: traces (with error trace count), spans (with error span count), **total cost in USD** (prominent), total tokens (with prompt/completion split), and error spans. A per-model breakdown table (spans, tokens, cost) appears when `/api/stats` returns models.
- **Trace list** from `GET /api/traces`:
  - Newest first, up to 100 traces per request.
  - Shows local start time, root span name, service, span count, duration, total tokens, **cost**, error indicator/count, and model chips.
  - Server-side search box (debounced, uses the `search` query parameter, matches root name / service / trace ID) with clear button and Escape-to-clear.
  - Refresh button and an optional auto-refresh toggle (every 5 seconds; skips ticks while the tab is hidden).
  - Loading, empty, filtered-empty, and error states with retry buttons.
  - The empty state points to the OTLP/HTTP ingest endpoint `POST /v1/traces`.
- **Trace detail** from `GET /api/traces/{trace_id}`:
  - Summary with duration, span/error counts, token breakdown, **cost**, status, service, trace ID, start time, models, and `session_id` when present.
  - Span tree built from `parent_span_id` (with cycle/orphan fallback) and indentation per nesting depth.
  - Proportional timeline bars relative to the trace's start/end time, including error highlighting in red.
  - Clicking a span selects it and shows: status/status message, timing (start, end, duration), service, OTel kind, OpenInference `span_kind`, model/provider, prompt/completion/total tokens, **cost**, span/parent/session IDs, readable `input.value` / `output.value` blocks (pretty-printed JSON when possible), and a full escaped attribute table.
  - The root span is selected automatically when a trace loads.
  - Correlated OTLP logs from `POST /v1/logs` appear in a time-ordered **Logs** panel (severity, body, attributes, and clickable span correlation) and in the selected span inspector when they match its `span_id`.
- **Resilience & safety**:
  - Missing or null fields are rendered as `—` / `$0.00` without breaking rendering.
  - Request sequencing ignores stale responses when switching traces or typing searches quickly.
  - All server-supplied text (names, services, attributes, input/output, models, errors) is HTML-escaped before rendering.
  - Responsive layout: two-column desktop panes (sticky scrollable trace list) collapse to a single column on mobile, with horizontal scrolling for the span timeline on very narrow screens.

## API expectations

The UI follows the shapes in the repository's `CONTRACT.md`:

- `GET /api/stats` → `{ trace_count, span_count, error_trace_count, error_span_count, prompt_tokens, completion_tokens, total_tokens, total_cost_usd, models[] }`
- `GET /api/traces?limit=100&search=...` → `{ traces[], total, limit, offset }`
- `GET /api/traces/{trace_id}` → `{ trace, spans[], logs[] }` (404 with `{ "error": "..." }` is shown as an error state with retry)
