#!/usr/bin/env python3
"""Send a real OpenInference/OTLP HTTP protobuf trace to BloodTrace."""
import json
import os
import sys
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

with urllib.request.urlopen(f"{base}/api/traces/{trace_id}", timeout=10) as resp:
    detail = json.load(resp)

assert detail["trace"]["span_count"] == 3, detail
assert detail["trace"]["total_tokens"] == 1500, detail
assert detail["trace"]["cached_input_tokens"] == 400, detail
assert abs(detail["trace"]["cost_usd"] - 0.00042) < 1e-12, detail
assert detail["trace"]["session_id"] == "smoke-session-1", detail
assert any(s["span_kind"] == "LLM" and s["model"] == "gpt-4o-mini" for s in detail["spans"]), detail
print(f"OK trace_id={trace_id} spans=3 tokens=1500 cached=400 cost=${detail['trace']['cost_usd']:.8f}")
