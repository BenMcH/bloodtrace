# BloodTrace server

Blood package implementing the BloodTrace MVP: OTLP/HTTP ingest (protobuf + JSON), SQLite storage, trace aggregation, cost tracking, JSON query API, and static UI serving.

## Build and run

Requires Blood 0.0.19, Clang 16+, and `BLOOD_CPU=generic` on non-x86-64-v3 hosts.

```sh
cd server
BLOOD_CPU=generic blood test
BLOOD_CPU=generic blood check
BLOOD_CPU=generic blood lint
BLOOD_CPU=generic blood build --release -o bloodtrace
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

Extracted OpenInference attributes:
- `openinference.span.kind`, `llm.model_name`, `llm.provider`, `session.id`
- `llm.token_count.prompt`, `llm.token_count.completion`, `llm.token_count.total`
- `llm.token_count.prompt_details.cache_read` / `llm.token_count.prompt_details.cache_input`
- `input.value`, `output.value` and every other span attribute (kept in the span attribute map)
- GenAI aliases such as `gen_ai.request.model`, `gen_ai.response.model`, `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens`, `gen_ai.usage.cache_read.input_tokens`, `gen_ai.conversation.id`

## Cost tracking

Every LLM span gets a `cost_usd`. If `llm.cost.total` or `gen_ai.cost.total` is present it is used directly. Otherwise BloodTrace prices the span from the model table:

```text
uncached_input = prompt_tokens - min(cached_input_tokens, prompt_tokens)
cost_usd = (uncached_input * input_per_million
          + cached_input_tokens * cached_input_per_million
          + completion_tokens * output_per_million) / 1_000_000
```

Unknown models or missing token counts cost `0`. Trace cost and stats cost are sums of span costs.

### Built-in pricing table (USD per 1,000,000 tokens)

The same table lives in `pricing.json` (usable with `--pricing pricing.json`) and is built into `pricing.blood`.

| Model | Input | Cached input | Output |
|---|---:|---:|---:|
| gpt-4o | 2.50 | 1.25 | 10.00 |
| gpt-4o-mini | 0.15 | 0.075 | 0.60 |
| gpt-4.1 | 2.00 | 0.50 | 8.00 |
| gpt-4.1-mini | 0.40 | 0.10 | 1.60 |
| gpt-4.1-nano | 0.10 | 0.025 | 0.40 |
| o1 | 15.00 | 7.50 | 60.00 |
| o1-mini | 3.00 | 1.50 | 12.00 |
| o3 | 10.00 | 2.50 | 40.00 |
| o3-mini | 1.10 | 0.55 | 4.40 |
| o4-mini | 1.10 | 0.275 | 4.40 |
| claude-3-5-sonnet | 3.00 | 0.30 | 15.00 |
| claude-3-5-haiku | 0.80 | 0.08 | 4.00 |
| claude-3-7-sonnet | 3.00 | 0.30 | 15.00 |
| claude-sonnet-4 | 3.00 | 0.30 | 15.00 |
| claude-opus-4 | 15.00 | 1.50 | 75.00 |
| claude-haiku-4 | 1.00 | 0.10 | 5.00 |
| gemini-1.5-pro | 1.25 | 0.3125 | 5.00 |
| gemini-1.5-flash | 0.075 | 0.01875 | 0.30 |
| gemini-2.0-flash | 0.10 | 0.025 | 0.40 |
| gemini-2.5-pro | 1.25 | 0.31 | 10.00 |
| gemini-2.5-flash | 0.30 | 0.075 | 2.50 |
| deepseek-chat | 0.27 | 0.07 | 1.10 |
| deepseek-reasoner | 0.55 | 0.14 | 2.19 |

Pricing overrides use:

```json
{
  "models": {
    "my-model": {
      "input_per_million": 1.0,
      "output_per_million": 2.0,
      "cached_input_per_million": 0.25
    }
  }
}
```

`cached_input_per_million` defaults to `input_per_million` when omitted. Matching is case-insensitive: exact name first, then longest substring match for dated/provider-prefixed names.

## Smoke test

```sh
cd server
./smoke/run_smoke.sh
```

The script builds the release binary, starts it on port `18080`, sends a real OpenInference/OTLP HTTP protobuf trace using `opentelemetry-sdk` + `opentelemetry-exporter-otlp-proto-http` + `openinference-semantic-conventions` (creating a temporary venv under `/tmp` if needed), verifies spans/tokens/cached tokens/cost/session in `/api/traces/{id}`, and stops the server.

## API

Implemented per `../CONTRACT.md`: `GET /api/health`, `GET /api/stats`, `GET /api/traces`, `GET /api/traces/{trace_id}`, `POST /v1/traces`, plus static UI serving from `--ui-dir`.

MVP notes:
- Spans and traces first; sessions are stored/displayed as `session_id` when present, annotations are not implemented yet.
- SQLite persistence (`bloodtrace.db` by default).
- No TLS, gRPC, gzip request decoding, or authentication yet.
