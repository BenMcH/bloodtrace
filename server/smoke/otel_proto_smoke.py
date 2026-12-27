#!/usr/bin/env python3
"""Send a real OpenInference/OTLP HTTP protobuf trace to BloodTrace."""
import json
import os
import sys
import time
import urllib.request

from opentelemetry import trace
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from openinference.semconv.trace import OpenInferenceSpanKindValues, SpanAttributes

base = os.environ.get("BLOODTRACE_URL", "http://127.0.0.1:18080").rstrip("/")
endpoint = os.environ.get("BLOODTRACE_OTLP_ENDPOINT", base + "/v1/traces")

provider = TracerProvider(resource=Resource.create({"service.name": "openinference-smoke"}))
provider.add_span_processor(SimpleSpanProcessor(OTLPSpanExporter(endpoint=endpoint)))
trace.set_tracer_provider(provider)
tracer = trace.get_tracer("bloodtrace.smoke")

with tracer.start_as_current_span("agent.run") as root:
    root_span_id = format(root.get_span_context().span_id, "016x")
    root.set_attribute(SpanAttributes.OPENINFERENCE_SPAN_KIND, OpenInferenceSpanKindValues.CHAIN.value)
    root.set_attribute(SpanAttributes.SESSION_ID, "smoke-session-1")
    root.set_attribute(SpanAttributes.INPUT_VALUE, json.dumps({"question": "hello"}))
    with tracer.start_as_current_span("llm.chat") as llm:
        llm.set_attribute(SpanAttributes.OPENINFERENCE_SPAN_KIND, OpenInferenceSpanKindValues.LLM.value)
        llm.set_attribute(SpanAttributes.LLM_MODEL_NAME, "gpt-4o-mini")
        llm.set_attribute(SpanAttributes.LLM_PROVIDER, "openai")
        llm.set_attribute(SpanAttributes.LLM_TOKEN_COUNT_PROMPT, 1000)
        llm.set_attribute(SpanAttributes.LLM_TOKEN_COUNT_PROMPT_DETAILS_CACHE_READ, 400)
        llm.set_attribute(SpanAttributes.LLM_TOKEN_COUNT_COMPLETION, 500)
        llm.set_attribute(SpanAttributes.INPUT_VALUE, "hello")
        llm.set_attribute(SpanAttributes.OUTPUT_VALUE, "hi")
    with tracer.start_as_current_span("tool.lookup") as tool:
        tool.set_attribute(SpanAttributes.OPENINFERENCE_SPAN_KIND, OpenInferenceSpanKindValues.TOOL.value)
        tool.set_attribute(SpanAttributes.INPUT_VALUE, '{"q":"weather"}')
        tool.set_attribute(SpanAttributes.OUTPUT_VALUE, '{"ok":true}')
    trace_id = format(root.get_span_context().trace_id, "032x")

provider.force_flush()
provider.shutdown()

log_payload = {
    "resourceLogs": [
        {
            "resource": {"attributes": [{"key": "service.name", "value": {"stringValue": "openinference-smoke"}}]},
            "scopeLogs": [
                {
                    "scope": {"name": "bloodtrace.smoke"},
                    "logRecords": [
                        {
                            "timeUnixNano": str(time.time_ns()),
                            "severityNumber": 9,
                            "severityText": "INFO",
                            "body": {"stringValue": "smoke correlated log"},
                            "traceId": trace_id,
                            "spanId": root_span_id,
                            "attributes": [{"key": "smoke.key", "value": {"stringValue": "ok"}}],
                        }
                    ],
                }
            ],
        }
    ]
}
log_req = urllib.request.Request(
    f"{base}/v1/logs",
    data=json.dumps(log_payload).encode("utf-8"),
    headers={"Content-Type": "application/json"},
    method="POST",
)
with urllib.request.urlopen(log_req, timeout=10) as resp:
    assert json.load(resp) == {}, "expected empty JSON response from /v1/logs"

with urllib.request.urlopen(f"{base}/api/traces/{trace_id}", timeout=10) as resp:
    detail = json.load(resp)

assert detail["trace"]["span_count"] == 3, detail
assert detail["trace"]["total_tokens"] == 1500, detail
assert detail["trace"]["cached_input_tokens"] == 400, detail
assert abs(detail["trace"]["cost_usd"] - 0.00042) < 1e-12, detail
assert detail["trace"]["session_id"] == "smoke-session-1", detail
assert any(s["span_kind"] == "LLM" and s["model"] == "gpt-4o-mini" for s in detail["spans"]), detail
assert len(detail["logs"]) == 1, detail
log = detail["logs"][0]
assert log["trace_id"] == trace_id, detail
assert log["span_id"] == root_span_id, detail
assert log["severity_text"] == "INFO" and log["severity_number"] == 9, detail
assert log["body"] == "smoke correlated log", detail
assert log["attributes"]["smoke.key"] == "ok", detail
print(f"OK trace_id={trace_id} spans=3 logs=1 tokens=1500 cached=400 cost=${detail['trace']['cost_usd']:.8f}")
