# BloodTrace

A lightweight, single-binary observability server for OpenTelemetry / OpenInference LLM traces, built for local and homelab use.

**Status:** early MVP — not production ready.

MVP focus:
- **Spans and traces first**
- **Cost tracking is mandatory**
- Sessions and annotations come later

## Layout

- `server/` — Blood HTTP/OTLP ingest + storage + query API server
- `ui/` — static web UI served by the server
- `CONTRACT.md` — API/data contract shared by server and UI

## Quickstart

```sh
cd server
blood pkg fetch
BLOOD_CPU=generic blood test --frozen
BLOOD_CPU=generic blood build --frozen --release -o bloodtrace
cd ..
./server/bloodtrace --port 6006 --db bloodtrace.db --ui-dir ui
```

Then open http://127.0.0.1:6006/ and point an OTLP/HTTP exporter (protobuf or JSON) at:

```text
http://127.0.0.1:6006/v1/traces
```

## Screenshots

![BloodTrace dashboard](docs/screenshots/dashboard.png)

![BloodTrace trace detail](docs/screenshots/trace-detail.png)

![BloodTrace mobile dashboard](docs/screenshots/mobile-dashboard.png)

## OpenInference / OpenTelemetry

```sh
export OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:6006
export OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
```

BloodTrace accepts OTLP/HTTP protobuf and JSON at `/v1/traces`. See `server/README.md` for the OpenInference attribute mapping, the full model pricing table (`server/pricing.json`, 693 models, plus human-readable `server/PRICING.md`), `--pricing` overrides, and the end-to-end smoke test (`server/smoke/run_smoke.sh`).

See `CONTRACT.md` for the API and cost-tracking rules.
