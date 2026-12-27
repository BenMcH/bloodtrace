#!/bin/sh
# Start BloodTrace, send a real OpenInference/OTLP protobuf trace, verify API, stop server.
set -eu
cd "$(dirname "$0")/.."
PORT="${PORT:-18080}"
DB="${DB:-/tmp/bloodtrace-smoke.db}"
PY="${PYTHON:-python3}"
if ! "$PY" -c 'import opentelemetry, openinference' >/dev/null 2>&1; then
  VENV="${BLOODTRACE_SMOKE_VENV:-/tmp/bloodtrace-smoke-venv}"
  if [ ! -x "$VENV/bin/python" ]; then
    python3 -m venv "$VENV"
    "$VENV/bin/pip" install -q --disable-pip-version-check \
      opentelemetry-sdk opentelemetry-exporter-otlp-proto-http openinference-semantic-conventions
  fi
  PY="$VENV/bin/python"
fi
rm -f "$DB" "$DB-wal" "$DB-shm"
blood pkg fetch
BLOOD_CPU=generic blood build --frozen --release -o bloodtrace >/dev/null
./bloodtrace --port "$PORT" --db "$DB" --ui-dir ../ui >/tmp/bloodtrace-smoke.log 2>&1 &
PID=$!
trap 'kill "$PID" 2>/dev/null || true; wait "$PID" 2>/dev/null || true; rm -f "$DB" "$DB-wal" "$DB-shm"' EXIT
i=0
while [ "$i" -lt 100 ]; do
  if curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; then break; fi
  i=$((i + 1)); sleep 0.1
done
BLOODTRACE_URL="http://127.0.0.1:$PORT" "$PY" smoke/otel_proto_smoke.py
curl -fsS "http://127.0.0.1:$PORT/api/stats" >/dev/null
curl -fsS "http://127.0.0.1:$PORT/" >/dev/null
echo "smoke OK"
