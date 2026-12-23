#!/usr/bin/env python3
"""Seed a running BloodTrace with a few realistic demo traces (JSON OTLP)."""
import json
import os
import sys
import urllib.request

base = os.environ.get("BLOODTRACE_URL", "http://127.0.0.1:6006").rstrip("/")

def kv(k, v):
    if isinstance(v, bool):
        return {"key": k, "value": {"boolValue": v}}
    if isinstance(v, int):
        return {"key": k, "value": {"intValue": str(v)}}
    if isinstance(v, float):
        return {"key": k, "value": {"doubleValue": v}}
    return {"key": k, "value": {"stringValue": str(v)}}

def span(trace, sid, parent, name, kind, start, dur_ms, service, attrs, status=1, status_msg=""):
    return {
        "traceId": trace,
        "spanId": sid,
        "parentSpanId": parent,
        "name": name,
        "kind": kind,
        "startTimeUnixNano": str(start),
        "endTimeUnixNano": str(start + int(dur_ms * 1_000_000)),
        "attributes": [kv(k, v) for k, v in attrs.items()],
        "status": {"code": status, "message": status_msg},
    }

def send(service, spans):
    payload = {"resourceSpans": [{
        "resource": {"attributes": [kv("service.name", service)]},
        "scopeSpans": [{"scope": {"name": "openinference.demo"}, "spans": spans}],
    }]}
    req = urllib.request.Request(f"{base}/v1/traces", data=json.dumps(payload).encode(), headers={"Content-Type": "application/json"}, method="POST")
    with urllib.request.urlopen(req, timeout=10) as r:
        if r.status != 200:
            raise SystemExit(f"ingest failed: {r.status}")

T0 = 1766000000000000000
# 1) multi-span research agent
trace = "a1" * 16
send("research-agent", [
    span(trace, "a1" * 8, "", "agent.research", 1, T0, 1850, "research-agent", {
        "openinference.span.kind": "CHAIN", "session.id": "demo-session-1",
        "input.value": json.dumps({"question": "How fast is Blood compared to nginx?"}),
        "output.value": json.dumps({"answer": "BloodTrace starts in milliseconds and uses very little RAM."}),
    }),
    span(trace, "a2" * 8, "a1" * 8, "retrieve.docs", 4, T0 + 80_000_000, 180, "research-agent", {
        "openinference.span.kind": "RETRIEVER",
        "input.value": "bloodtrace startup memory benchmark",
        "output.value": json.dumps({"docs": 3, "top": "bloodtrace-overview"}),
    }),
    span(trace, "a3" * 8, "a1" * 8, "llm.chat", 3, T0 + 300_000_000, 850, "research-agent", {
        "openinference.span.kind": "LLM", "llm.model_name": "gpt-4o-mini", "llm.provider": "openai",
        "llm.token_count.prompt": 12000, "llm.token_count.completion": 1800,
        "llm.token_count.prompt_details.cache_read": 4000, "llm.token_count.prompt_details.cache_write": 1000,
        "input.value": "Summarize the demo traces for a technical audience.",
        "output.value": "BloodTrace has a tiny native binary, millisecond startup, and low idle memory.",
    }),
    span(trace, "a4" * 8, "a1" * 8, "llm.synthesize", 3, T0 + 1200_000_000, 550, "research-agent", {
        "openinference.span.kind": "LLM", "llm.model_name": "claude-sonnet-4-5", "llm.provider": "anthropic",
        "llm.token_count.prompt": 8000, "llm.token_count.completion": 1200,
        "llm.token_count.prompt_details.cache_read": 2000, "llm.token_count.prompt_details.cache_write": 500,
        "input.value": "Write the final answer in 2 sentences.",
        "output.value": "BloodTrace is a lightweight observability server for local LLM tracing.",
    }),
])
# 2) support agent with an error span
trace = "b2" * 16
send("support-bot", [
    span(trace, "b1" * 8, "", "support.triage", 1, T0 + 5_000_000_000, 980, "support-bot", {
        "openinference.span.kind": "AGENT", "session.id": "demo-session-2",
        "input.value": json.dumps({"ticket": "Order #4821 has not arrived"}),
        "output.value": json.dumps({"priority": "high", "route": "refunds"}),
    }),
    span(trace, "b2" * 8, "b1" * 8, "llm.classify", 3, T0 + 5_050_000_000, 160, "support-bot", {
        "openinference.span.kind": "LLM", "llm.model_name": "gpt-4o-mini", "llm.provider": "openai",
        "llm.token_count.prompt": 500, "llm.token_count.completion": 80,
        "input.value": "Classify this support ticket: Order #4821 has not arrived",
        "output.value": "priority=high route=refunds",
    }),
    span(trace, "b3" * 8, "b1" * 8, "tool.crm_lookup", 4, T0 + 5_250_000_000, 320, "support-bot", {
        "openinference.span.kind": "TOOL",
        "input.value": json.dumps({"order_id": 4821}),
        "output.value": "timeout",
    }, status=2, status_msg="CRM lookup timed out after 300ms"),
    span(trace, "b4" * 8, "b1" * 8, "llm.reply", 3, T0 + 5_600_000_000, 280, "support-bot", {
        "openinference.span.kind": "LLM", "llm.model_name": "gpt-4o", "llm.provider": "openai",
        "llm.token_count.prompt": 2500, "llm.token_count.completion": 400,
        "llm.token_count.prompt_details.cache_read": 1000,
        "input.value": "Draft a reply to the customer.",
        "output.value": "Thanks for reaching out — I’m escalating your order to our fulfilment team.",
    }),
])
# 3) batch summarizer using threshold-priced Gemini
trace = "c3" * 16
send("batch-worker", [
    span(trace, "c1" * 8, "", "batch.summarize", 1, T0 + 10_000_000_000, 5200, "batch-worker", {
        "openinference.span.kind": "CHAIN", "session.id": "demo-session-3",
        "input.value": "Summarize 210k tokens of quarterly reports",
        "output.value": "Key themes: retention, margin, and a faster tracing backend.",
    }),
    span(trace, "c2" * 8, "c1" * 8, "llm.summarize", 3, T0 + 10_100_000_000, 4200, "batch-worker", {
        "openinference.span.kind": "LLM", "llm.model_name": "gemini-2.5-pro", "llm.provider": "google",
        "llm.token_count.prompt": 210000, "llm.token_count.completion": 1500,
        "llm.token_count.prompt_details.cache_read": 50000,
        "input.value": "<210k token quarterly report bundle>",
        "output.value": "Key themes: retention, margin, and a faster tracing backend.",
    }),
    span(trace, "c3" * 8, "c1" * 8, "llm.followup", 3, T0 + 14_400_000_000, 350, "batch-worker", {
        "openinference.span.kind": "LLM", "llm.model_name": "gpt-5", "llm.provider": "openai",
        "llm.token_count.prompt": 1500, "llm.token_count.completion": 300,
        "llm.token_count.prompt_details.cache_read": 500,
        "input.value": "Give me one headline.",
        "output.value": "A tiny tracer with a big speed advantage.",
    }),
])
# 4) simple chat trace
trace = "d4" * 16
send("playground", [
    span(trace, "d1" * 8, "", "llm.chat", 3, T0 + 20_000_000_000, 420, "playground", {
        "openinference.span.kind": "LLM", "llm.model_name": "gpt-4o-mini", "llm.provider": "openai",
        "llm.token_count.prompt": 200, "llm.token_count.completion": 50,
        "input.value": "Say hello in Blood style.",
        "output.value": "Hello from a single native binary.",
    }),
])
# 5) embedding trace
trace = "e5" * 16
send("search-indexer", [
    span(trace, "e1" * 8, "", "embed.documents", 3, T0 + 25_000_000_000, 610, "search-indexer", {
        "openinference.span.kind": "EMBEDDING", "llm.model_name": "text-embedding-3-large", "llm.provider": "openai",
        "llm.token_count.prompt": 5000,
        "input.value": "Indexed 12 documents",
        "output.value": "stored 12 vectors",
    }),
])
print(f"seeded 5 traces into {base}")
