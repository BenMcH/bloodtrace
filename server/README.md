# BloodTrace server

Blood package implementing the BloodTrace MVP: OTLP/HTTP ingest (protobuf + JSON), SQLite storage, trace aggregation, cost tracking, JSON query API, and static UI serving.

## Build and run

Requires Blood 0.0.30, Clang 16+, and `BLOOD_CPU=generic` on non-x86-64-v3 hosts.

```sh
cd server
blood pkg fetch
BLOOD_CPU=generic blood test --frozen
BLOOD_CPU=generic blood check --frozen
BLOOD_CPU=generic blood lint --frozen
BLOOD_CPU=generic blood build --frozen --release -o bloodtrace
cd ..
./server/bloodtrace --port 6006 --db bloodtrace.db --ui-dir ui
```

Flags: `--port` (default `6006`), `--host` (default `127.0.0.1`), `--db` (default `bloodtrace.db`), `--ui-dir` (default `ui`), `--pricing PATH`, `--version`, `--help`.

Then open <http://127.0.0.1:6006/>.

## OpenInference / OpenTelemetry tracing

Point any OpenInference-instrumented app's OTLP/HTTP exporter at BloodTrace:

```sh
export OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:6006
export OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
```

The server accepts both `application/x-protobuf` (the usual OpenInference/OTel default) and `application/json` at `POST /v1/traces` (also `/v1/traces/` and `/api/otlp/v1/traces`). gRPC and gzip bodies are not implemented yet.

### Correlated application logs

Blood 0.0.30's `std.log` spans and `otel.http` exporter emit OTLP log records carrying W3C `trace_id` / `span_id`. BloodTrace accepts those records at `POST /v1/logs` (also `/v1/logs/` and `/api/otlp/v1/logs`) in OTLP/HTTP protobuf or JSON. Logs with a matching `trace_id` are stored and returned in `GET /api/traces/{trace_id}` as a time-ordered `logs` array, and the UI shows them on the trace timeline and per-span inspector. Records without trace context are accepted but are not attached to a trace.

Extracted OpenInference attributes:
- `openinference.span.kind`, `llm.model_name`, `llm.provider`, `session.id`
- `llm.token_count.prompt`, `llm.token_count.completion`, `llm.token_count.total`
- `llm.token_count.prompt_details.cache_read` / `llm.token_count.prompt_details.cache_input`
- `input.value`, `output.value` and every other span attribute (kept in the span attribute map)
- GenAI aliases such as `gen_ai.request.model`, `gen_ai.response.model`, `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens`, `gen_ai.usage.cache_read.input_tokens`, `gen_ai.conversation.id`

## Cost tracking

Every LLM span gets a `cost_usd`. If `llm.cost.total` or `gen_ai.cost.total` is present it is used directly. Otherwise BloodTrace prices the span from the model table:

```text
read = min(cached_input_tokens, prompt_tokens)
write = min(cache_write_tokens, prompt_tokens - read)
uncached_input = prompt_tokens - read - write
cost_usd = (uncached_input * input_per_million
          + read * cached_input_per_million
          + write * cache_write_per_million
          + completion_tokens * output_per_million) / 1_000_000
```

Unknown models or missing token counts cost `0`. Trace cost and stats cost are sums of span costs.

### Model pricing table

BloodTrace ships the full Arize Phoenix model cost manifest in `pricing.json` (693 models, generated `2026-12-22T13:03:48Z` from Phoenix's `cost_tracking/manifests/v1.json`) and auto-loads it on startup when `--pricing` is not given (`server/pricing.json` or `pricing.json`). The complete human-readable table with input, cached input, cache write, output, and prompt-threshold columns is in [`PRICING.md`](PRICING.md). Regenerate both files with:

```sh
python3 scripts/sync_phoenix_pricing.py
```

The small built-in fallback table in `pricing.blood` matches Phoenix's rates for core OpenAI/Anthropic/Gemini models (including `cache_read` and `cache_write` rates and threshold pricing for Claude Sonnet 4 and Gemini 2.5 Pro).

Phoenix's threshold pricing is supported: when `prompt_tokens > threshold_prompt_tokens`, the threshold rates are used for input, cached input, cache write, and output.

Pricing overrides use:

```json
{
  "models": {
    "my-model": {
      "input_per_million": 1.0,
      "output_per_million": 2.0,
      "cached_input_per_million": 0.25,
      "cache_write_per_million": 1.25
    }
  }
}
```

`cached_input_per_million` and `cache_write_per_million` default to `input_per_million` when omitted. Optional `threshold_prompt_tokens` plus `threshold_input_per_million`, `threshold_output_per_million`, `threshold_cached_input_per_million`, and `threshold_cache_write_per_million` enable Phoenix-style threshold pricing. Matching is case-insensitive: exact name first, then longest substring match for dated/provider-prefixed names.

## Smoke test

```sh
cd server
blood pkg fetch
./smoke/run_smoke.sh
```

The script builds the release binary, starts it on port `18080`, sends a real OpenInference/OTLP HTTP protobuf trace using `opentelemetry-sdk` + `opentelemetry-exporter-otlp-proto-http` + `openinference-semantic-conventions` (creating a temporary venv under `/tmp` if needed), posts a correlated OTLP log to `/v1/logs`, verifies spans/tokens/cached tokens/cost/session and the correlated log in `/api/traces/{id}`, and stops the server.

## API

Implemented per `../CONTRACT.md`: `GET /api/health`, `GET /api/stats`, `GET /api/traces`, `GET /api/traces/{trace_id}` (including correlated `logs`), `POST /v1/traces`, `POST /v1/logs`, plus static UI serving from `--ui-dir`.

MVP notes:
- Spans and traces first; sessions are stored/displayed as `session_id` when present, annotations are not implemented yet.
- SQLite persistence (`bloodtrace.db` by default).
- No TLS, gRPC, gzip request decoding, or authentication yet.
