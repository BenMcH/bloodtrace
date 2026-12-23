#!/usr/bin/env python3
"""Generate server/pricing.json and server/PRICING.md from Arize Phoenix's model cost manifest."""
import json
import urllib.request
from pathlib import Path

MANIFEST_URL = (
    "https://raw.githubusercontent.com/Arize-ai/phoenix/main/"
    "src/phoenix/server/cost_tracking/manifests/v1.json"
)


def rate(token_prices, token_type, is_prompt, field="base_rate"):
    for tp in token_prices:
        if tp.get("token_type") == token_type and tp.get("is_prompt") is is_prompt:
            return tp.get(field)
    return None


def customization(token_prices, token_type, is_prompt):
    for tp in token_prices:
        if tp.get("token_type") == token_type and tp.get("is_prompt") is is_prompt:
            return tp.get("customization")
    return None


def main():
    with urllib.request.urlopen(MANIFEST_URL, timeout=60) as resp:
        manifest = json.load(resp)

    # LLM models first, then non-LLM entries whose names don't collide.
    entries = []
    seen = set()
    for section in ("models", "non_llm_models"):
        for m in manifest.get(section, []):
            key = m["name"].lower()
            if key in seen:
                continue
            seen.add(key)
            entries.append(m)

    models = {}
    rows = []
    for m in entries:
        tps = m["token_prices"]
        inp = rate(tps, "input", True) or 0.0
        out = rate(tps, "output", False) or 0.0
        cache_read = rate(tps, "cache_read", True)
        cache_write = rate(tps, "cache_write", True)
        eff_cache_read = inp if cache_read is None else cache_read
        eff_cache_write = inp if cache_write is None else cache_write
        rec = {
            "input_per_million": round(inp * 1_000_000, 9),
            "output_per_million": round(out * 1_000_000, 9),
            "cached_input_per_million": round(eff_cache_read * 1_000_000, 9),
            "cache_write_per_million": round(eff_cache_write * 1_000_000, 9),
        }
        thresholds = []
        for token_type, is_prompt in (
            ("input", True),
            ("output", False),
            ("cache_read", True),
            ("cache_write", True),
        ):
            cu = customization(tps, token_type, is_prompt)
            if cu and cu.get("type") == "threshold_based" and cu.get("key") == "llm.token_count.prompt":
                thresholds.append((token_type, float(cu["threshold"]), float(cu["new_rate"])))
        if thresholds:
            threshold = max(t[1] for t in thresholds)
            rec["threshold_prompt_tokens"] = int(threshold)
            for token_type, th, new_rate in thresholds:
                if th != threshold:
                    continue
                field = {
                    "input": "threshold_input_per_million",
                    "output": "threshold_output_per_million",
                    "cache_read": "threshold_cached_input_per_million",
                    "cache_write": "threshold_cache_write_per_million",
                }[token_type]
                rec[field] = round(new_rate * 1_000_000, 9)
            rec.setdefault("threshold_input_per_million", rec["input_per_million"])
            rec.setdefault("threshold_output_per_million", rec["output_per_million"])
            rec.setdefault("threshold_cached_input_per_million", rec["cached_input_per_million"])
            rec.setdefault("threshold_cache_write_per_million", rec["cache_write_per_million"])
        models[m["name"].lower()] = rec
        rows.append((m["name"], m.get("type", "LLM"), rec))

    out_dir = Path(__file__).resolve().parent.parent / "server"
    payload = {
        "schema_version": manifest.get("schema_version", 1),
        "source": MANIFEST_URL,
        "generated_at": manifest.get("generated_at"),
        "model_count": len(models),
        "models": models,
    }
    (out_dir / "pricing.json").write_text(json.dumps(payload, indent=2, sort_keys=True) + "\n")

    rows.sort(key=lambda r: r[0].lower())
    lines = [
        "# BloodTrace model pricing table",
        "",
        f"Generated from Arize Phoenix's manifest (`{manifest.get('generated_at')}`).",
        f"Models: **{len(models)}** (LLM + unique non-LLM entries).",
        "",
        "All rates are USD per 1,000,000 tokens. `Cached in` is Phoenix's `cache_read`;",
        "`Cache write` is `cache_write`. When a model has no cache rate, Phoenix falls back",
        "to the input rate. Threshold rows apply when prompt tokens exceed the threshold.",
        "",
        "| Model | Type | Input | Cached in | Cache write | Output | Prompt threshold |",
        "|---|---|---:|---:|---:|---:|---:|",
    ]
    for name, mtype, rec in rows:
        threshold = rec.get("threshold_prompt_tokens")
        lines.append(
            f"| `{name}` | {mtype} | {rec['input_per_million']:g} | "
            f"{rec['cached_input_per_million']:g} | {rec['cache_write_per_million']:g} | "
            f"{rec['output_per_million']:g} | "
            f"{threshold if threshold else '—'} |"
        )
    (out_dir / "PRICING.md").write_text("\n".join(lines) + "\n")
    print(f"wrote {out_dir/'pricing.json'} ({len(models)} models) and {out_dir/'PRICING.md'}")


if __name__ == "__main__":
    main()
