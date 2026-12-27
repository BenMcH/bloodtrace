# BloodTrace MVP Contract

BloodTrace is a lightweight observability server for OpenTelemetry/OpenInference LLM traces. The MVP must ingest OTLP/HTTP JSON spans, persist them, expose traces/spans through a JSON API, and show them in a static web UI. **Spans and traces come first; cost tracking is mandatory.** Sessions and annotations are future work (store `session_id` when present, but do not build session/annotation features yet).

## Repository layout

- `server/` — Blood package implementing the server (owned by the server agent)
- `ui/` — static HTML/CSS/JS frontend (owned by the UI agent)
- `README.md`, `CONTRACT.md` — shared docs

Do not edit files outside your assigned directory.

## Server CLI and serving

Binary name: `bloodtrace`.

Flags:
- `--port N` (default `6006`; Phoenix-compatible default)
- `--host ADDR` (default `127.0.0.1`)
- `--db PATH` (default `bloodtrace.db`)
- `--ui-dir DIR` (default `ui`)
- `--pricing PATH` (optional JSON pricing override)

Behavior:
- Serve the UI at `GET /` and static assets from `--ui-dir` (`/app.js`, `/styles.css`, etc.).
- Serve API under `/api/*`.
- Ingest OTLP/HTTP at `POST /v1/traces` (also accept `/v1/traces/` and alias `/api/otlp/v1/traces`). Must accept **both** `application/json` and `application/x-protobuf` (OpenInference/OpenTelemetry SDKs default to OTLP/HTTP protobuf).
- Add permissive CORS headers for `/api/*` and `/v1/traces*` (`Access-Control-Allow-Origin: *`, allow `Content-Type`, handle `OPTIONS`).
- Persist data durably (SQLite preferred, e.g. `pkg/bsqlite` + `pkg/sql`; an equivalent durable store is acceptable if SQLite is impractical). Data must survive restart.
- Upsert/deduplicate spans by `(trace_id, span_id)`.

## OTLP ingest

`POST /v1/traces` accepts standard OTLP/HTTP `ExportTraceServiceRequest` in **both**:
- `Content-Type: application/x-protobuf` (required for real OpenInference / OpenTelemetry SDK exporters; default OTLP/HTTP protocol)
- `Content-Type: application/json` (handy for curl/tests)

### OpenInference compatibility (required)

An OpenInference-instrumented app must be able to trace to BloodTrace by pointing its OTLP/HTTP exporter at `http://<host>:6006` (traces path `/v1/traces`) with `http/protobuf` (the common default). Support the standard OTLP protobuf wire format for `ExportTraceServiceRequest` (`resource_spans=1`, `ResourceSpans.resource=1`, `scope_spans=2`, `ScopeSpans.spans=2`, `Span.trace_id=1`, `span_id=2`, `parent_span_id=4`, `name=5`, `kind=6`, `start_time_unix_nano=7`, `end_time_unix_nano=8`, `attributes=9`, `status=15`, `KeyValue.key=1`, `KeyValue.value=2`, `AnyValue` oneof string=1/bool=2/int=3/double=4/array=5/kvlist=6/bytes=7, `Status.code=3`, `Status.message=2`). `pkg/proto` may help, or a small hand-rolled decoder is fine. Also accept `Content-Encoding: gzip` if easy.

Required verification: include a repeatable smoke script/test (e.g. Python using `opentelemetry-sdk` + `opentelemetry-exporter-otlp-proto-http` with `openinference.span.kind`/`llm.*` attributes, or an equivalent protobuf fixture) that sends a real OTLP/HTTP protobuf trace to the running server and verifies the trace + computed cost appear in `/api/traces`. Document it in `server/README.md`.

### JSON ingest example

`POST /v1/traces` with `Content-Type: application/json` accepts:

```json
{
  "resourceSpans": [
    {
      "resource": {
        "attributes": [
          {"key": "service.name", "value": {"stringValue": "my-agent"}}
        ]
      },
      "scopeSpans": [
        {
          "scope": {"name": "openinference.instrumentation"},
          "spans": [
            {
              "traceId": "0123456789abcdef0123456789abcdef",
              "spanId": "0123456789abcdef",
              "parentSpanId": "",
              "name": "llm.chat",
              "kind": 3,
              "startTimeUnixNano": "1766000000000000000",
              "endTimeUnixNano": "1766000001230000000",
              "attributes": [
                {"key": "llm.model_name", "value": {"stringValue": "gpt-4o-mini"}},
                {"key": "llm.token_count.prompt", "value": {"intValue": "120"}},
                {"key": "llm.token_count.completion", "value": {"intValue": "45"}},
                {"key": "input.value", "value": {"stringValue": "hello"}},
                {"key": "output.value", "value": {"stringValue": "hi"}}
              ],
              "status": {"code": 1, "message": ""}
            }
          ]
        }
      ]
    }
  ]
}
```

Requirements:
- Accept attribute values: `stringValue`, `intValue`, `doubleValue`, `boolValue`, `arrayValue`, `kvlistValue`. `intValue` may arrive as a JSON string or number. Store complex values as compact JSON strings in the flat attribute map. Protobuf `bytesValue`/`arrayValue`/`kvlistValue` should be stored as JSON strings too.
- Protobuf trace/span IDs are raw bytes; encode them as lowercase hex strings (trace: 32 hex chars, span: 16 hex chars).
- Trace/span IDs: hex strings (case-insensitive); normalize to lowercase.
- Timestamps: accept string or number Unix nanos. `startTimeUnixNano`/`endTimeUnixNano`; compute duration.
- Resource `service.name` applies to spans; default `unknown_service`.
- OTLP span `kind` 0..5 maps to `unspecified|internal|server|client|producer|consumer`.
- `status.code`: 0 unset, 1 ok, 2 error; store status message.
- Return HTTP 200 with JSON `{}` (or `{"partialSuccess":{}}`) on success; 400 with `{"error":"..."}` on malformed input. Empty `resourceSpans` is valid.

## Extracted span fields and aliases

Extract from attributes, preferring OpenInference names then GenAI aliases:
- model: `llm.model_name`, then `gen_ai.response.model`, then `gen_ai.request.model`
- provider: `llm.provider`, then `gen_ai.provider.name`
- prompt_tokens: `llm.token_count.prompt`, then `gen_ai.usage.input_tokens`
- completion_tokens: `llm.token_count.completion`, then `gen_ai.usage.output_tokens`
- total_tokens: `llm.token_count.total`, then `gen_ai.usage.total_tokens`, else prompt+completion if available
- cached_input_tokens: `llm.token_count.prompt_details.cache_read`, `llm.token_count.prompt_details.cache_input`, then `gen_ai.usage.cache_read.input_tokens`
- cache_write_tokens: `llm.token_count.prompt_details.cache_write`, then `gen_ai.usage.cache_creation.input_tokens`
- session_id: `session.id`, `openinference.session.id`, or `gen_ai.conversation.id`
- span_kind: `openinference.span.kind` (e.g. LLM, CHAIN, TOOL, RETRIEVER, AGENT, EMBEDDING)
- Keep ALL span attributes in the attribute map so the UI can inspect `input.value`, `output.value`, `input.mime_type`, `output.mime_type`, messages, etc. OpenInference attributes include `openinference.span.kind`, `llm.model_name`, `llm.provider`, `llm.token_count.prompt/completion/total`, `llm.cost.total`, `input.value`, `output.value`, `llm.input_messages.*`, `llm.output_messages.*`, `session.id`.

Numeric coercion: accept JSON numbers or decimal numeric strings; ignore invalid/missing values.

## Cost tracking (MANDATORY)

Per span:
1. If attribute `llm.cost.total` or `gen_ai.cost.total` exists and parses as a non-negative number, use it as `cost_usd`.
2. Otherwise compute from model pricing with input, cached input, cache write, and output rates:
   ```text
   read = min(cached_input_tokens, prompt_tokens)
   write = min(cache_write_tokens, prompt_tokens - read)
   uncached = prompt_tokens - read - write
   cost_usd = (uncached * input_per_million
             + read * cached_input_per_million
             + write * cache_write_per_million
             + completion_tokens * output_per_million) / 1_000_000
   ```
   using the pricing table (full Arize Phoenix manifest in `server/pricing.json`, auto-loaded; built-in fallback), overridable/extendable via `--pricing PATH`. When `threshold_prompt_tokens` is set and `prompt_tokens > threshold_prompt_tokens`, the `threshold_*_per_million` rates are used.
3. Unknown model or missing token counts => cost 0 (do not guess).
4. `cached_input_per_million` defaults to `input_per_million` when omitted in a pricing override.

Pricing file schema:

```json
{
  "models": {
    "gpt-4o-mini": {"input_per_million": 0.15, "output_per_million": 0.60, "cached_input_per_million": 0.075}
  }
}
```

Built-in table must cover common OpenAI, Anthropic, Google Gemini, and DeepSeek models (at least: gpt-4o, gpt-4o-mini, gpt-4.1, gpt-4.1-mini, gpt-4.1-nano, o1, o1-mini, o3, o3-mini, o4-mini, claude-3-5-sonnet, claude-3-5-haiku, claude-3-7-sonnet, claude-sonnet-4, claude-opus-4, claude-haiku-4, gemini-1.5-pro, gemini-1.5-flash, gemini-2.0-flash, gemini-2.5-pro, gemini-2.5-flash, deepseek-chat, deepseek-reasoner). Document exact prices used in `server/README.md` (or `server/pricing.json`). Matching should be case-insensitive, exact first, then tolerant prefix/substring matching for dated/provider-prefixed names.

Trace cost is the sum of its spans' `cost_usd` (document any double-counting caveat).

## Trace aggregation

- Root span: span with empty/missing `parentSpanId`, or if none, the earliest span in the trace.
- Summary fields: `trace_id`, `root_name`, `service_name`, `start_time_unix_nano` (string), `start_time_iso` (RFC3339 string), `end_time_unix_nano` (string), `duration_ms` (number), `span_count`, `error_count`, `prompt_tokens`, `completion_tokens`, `total_tokens`, `cost_usd`, `models` (array of unique non-null model names), `session_id` (string or null), `status` (`"ok"` or `"error"`; error if any span status error or error_count > 0).
- Sort trace list newest first by start time.

## HTTP API

All responses `application/json`. Errors: `{"error":"message"}` with 4xx/5xx.

### `GET /api/health`
```json
{"ok": true, "service": "bloodtrace", "version": "0.1.0", "trace_count": 0, "span_count": 0}
```

### `GET /api/stats`
```json
{
  "trace_count": 0,
  "span_count": 0,
  "error_trace_count": 0,
  "error_span_count": 0,
  "prompt_tokens": 0,
  "completion_tokens": 0,
  "total_tokens": 0,
  "total_cost_usd": 0.0,
  "models": [
    {"model": "gpt-4o-mini", "span_count": 1, "total_tokens": 165, "cost_usd": 0.000045}
  ]
}
```

### `GET /api/traces`
Query params: `limit` (default 50, max 500), `offset` (default 0), optional `search` (matches root_name/service_name/trace_id), `service`, `status` (`ok`|`error`), `model`, `session_id`.

Response:
```json
{
  "traces": [
    {
      "trace_id": "...",
      "root_name": "llm.chat",
      "service_name": "my-agent",
      "start_time_unix_nano": "1766000000000000000",
      "start_time_iso": "2025-12-17T...",
      "end_time_unix_nano": "...",
      "duration_ms": 123.0,
      "span_count": 3,
      "error_count": 0,
      "prompt_tokens": 120,
      "completion_tokens": 45,
      "total_tokens": 165,
      "cost_usd": 0.000045,
      "models": ["gpt-4o-mini"],
      "session_id": null,
      "status": "ok"
    }
  ],
  "total": 1,
  "limit": 50,
  "offset": 0
}
```

### `POST /v1/logs`
Accepts OTLP/HTTP JSON and protobuf log batches. Logs are stored even when they arrive before their spans. Trace detail includes matching logs ordered by timestamp, then insertion order. Logs without a trace ID remain in SQLite and do not appear in trace detail.

### `GET /api/traces/{trace_id}`
Returns `{"trace": <summary>, "spans": [ ... ], "logs": [ ... ]}` or 404 `{"error":"trace not found"}`. Each span:
```json
{
  "trace_id": "...",
  "span_id": "...",
  "parent_span_id": null,
  "name": "llm.chat",
  "kind": "client",
  "service_name": "my-agent",
  "start_time_unix_nano": "1766000000000000000",
  "end_time_unix_nano": "...",
  "duration_ms": 123.0,
  "status_code": 1,
  "status": "ok",
  "status_message": "",
  "attributes": {"llm.model_name": "gpt-4o-mini"},
  "model": "gpt-4o-mini",
  "provider": "openai",
  "span_kind": "LLM",
  "prompt_tokens": 120,
  "completion_tokens": 45,
  "total_tokens": 165,
  "cached_input_tokens": 0,
  "cost_usd": 0.000045,
  "session_id": null
}
```
Spans may be returned in any order; UI builds the tree from `parent_span_id`. Sort by start time if convenient.

## UI requirements (`ui/`)

Vanilla HTML/CSS/JS, no build step, no external CDN/network dependencies. Served at `/` by the server.

- Header/brand "BloodTrace", refresh button, optional auto-refresh toggle (e.g. 5s).
- Stats cards from `/api/stats`: traces, spans, total cost (prominent, formatted USD), total tokens, error count.
- Trace list from `/api/traces`: newest first; columns/show: time, root name, service, span count, duration, tokens, cost, models, status. Search box (can use `search` param or client filter); error/status indicator.
- Click a trace -> fetch `/api/traces/{id}` and show trace detail:
  - Summary (duration, spans, tokens, cost, status, session id if present)
  - Span tree with indentation (build from `parent_span_id`), timeline bars proportional to trace duration, error highlighting
  - Selecting a span shows detail: timing, status, model/provider, span kind, prompt/completion/total tokens, cost, attribute table, and readable `input.value` / `output.value` blocks (pretty-print JSON strings if possible)
- Loading, empty, and error states. Empty state should mention the OTLP endpoint `/v1/traces`.
- Responsive, clean dark theme. Cost must be visible in list, detail, and stats.
- Files: `ui/index.html`, `ui/app.js`, `ui/styles.css`, `ui/README.md`. No other server/UI files should be required at runtime.
