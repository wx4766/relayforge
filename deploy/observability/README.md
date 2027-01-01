# Observability: real Collector onboarding (P1-4)

RelayForge exports OpenTelemetry traces, metrics and logs over OTLP/HTTP when
`OTEL_ENABLED=true`. This directory contains everything needed to run a real
Collector + Prometheus next to the production Compose stack.

| File | Purpose |
|---|---|
| `otel-collector.yaml` | Collector pipeline: OTLP HTTP `:4318` / gRPC `:4317` in, batch, Prometheus exporter `:8889`, traces to `TRACE_BACKEND_ENDPOINT` |
| `docker-compose.observability.yml` | Optional Compose overlay adding `otel-collector` + `prometheus` on the production `backend` network |
| `prometheus.yml` | Prometheus scrape config (`otel-collector:8889`) + alert rule file |
| `prometheus-alerts.yml` | 13 alert rules (outbox backlog, stuck PROCESSING, DLQ, unauthorized merge, inbox age, agent heartbeat, artifact finalize, verification failure, authz deny spike, GitHub rate limit, execution failure rate, no agents online, work item completion degraded) |

## 1. Start the production stack with observability

From the repository root, with the same env as the normal production deployment
(see `deploy/README.md`):

```bash
export TRACE_BACKEND_ENDPOINT=https://tempo.example/api/otlp
export TRACE_BACKEND_AUTH_HEADER="Bearer <token>"   # omit if the backend needs no auth
export OTEL_ENABLED=true
export OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318

docker compose -f docker-compose.prod.yml \
  -f deploy/observability/docker-compose.observability.yml up -d --build
docker compose -f docker-compose.prod.yml \
  -f deploy/observability/docker-compose.observability.yml ps
```

Both `api` and `worker` inherit `OTEL_ENABLED`, `OTEL_EXPORTER_OTLP_ENDPOINT`,
`OTEL_SERVICE_NAME`, `OTEL_METRIC_EXPORT_INTERVAL` and `OTEL_LOGS_ENABLED` from
the base compose `x-app-env` block. `OTEL_LOGS_ENABLED=true` (default) ships
structured logs as OTel log records over OTLP `/v1/logs`; stdout JSON logs stay
enabled as well.

Where the trace backend is an OTLP/HTTP trace endpoint without auth (for
example a local Tempo), set `TRACE_BACKEND_AUTH_HEADER` to an empty value; the
Collector still sends the (empty) header. For a local-only smoke without any
trace backend, change the traces exporter in `otel-collector.yaml` to `debug`
and remove the `otlphttp/traces` exporter from the pipeline.

## 2. Verify the pipeline

```bash
# Collector is receiving and Prometheus exporter is up (relayforge_* series appear
# after the first API/worker export interval, default 60s).
curl -fsS http://127.0.0.1:8889/metrics | grep '^relayforge_' | head

# Prometheus targets: relayforge-collector should be UP, rules loaded.
curl -fsS http://127.0.0.1:9090/api/v1/targets | grep -o '"health":"[a-z]*"' | head
curl -fsS http://127.0.0.1:9090/api/v1/rules | grep -o 'relayforge_[a-z_]*' | sort -u | head

# Generate traffic and confirm a trace id appears in logs + audit metadata.
curl -fsS http://127.0.0.1/api/v1/health/live >/dev/null
docker compose -f docker-compose.prod.yml logs --tail=20 api | grep -o '"traceId":"[^"]*"' | head
```

Key series to check after traffic: `relayforge_outbox_events_total`,
`relayforge_delivery_attempts_total`, `relayforge_delivery_dead_letters_total`,
`relayforge_inbox_pending`, `relayforge_http_request_duration_seconds_*`.
Metric names and alert rules are documented in
`docs/development/rf-014-opentelemetry.md`.

## 3. Without the overlay

- **Direct Prometheus scrape**: set `OTEL_METRICS_PROMETHEUS_PORT=9464` on
  `api`/`worker` and scrape `api:9464/metrics` / `worker:9464/metrics`; keep
  OTLP only for traces (or disable traces).
- **External Collector**: point `OTEL_EXPORTER_OTLP_ENDPOINT` at your own
  Collector/ingress and adapt the exporters in `otel-collector.yaml`.
- The health endpoints (`/health/live`, `/health/ready`, `/health/worker`) and
  structured JSON logs remain the fallback when no observability stack is
  deployed.

## 4. Troubleshooting

| Symptom | Check | Fix |
|---|---|---|
| No `relayforge_*` series on `:8889` | `docker compose logs otel-collector`; API/worker env `OTEL_ENABLED=true`; `OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318` | Fix endpoint/network; wait one export interval or set `OTEL_METRIC_EXPORT_INTERVAL=10000` for verification |
| Collector container exits on start | `TRACE_BACKEND_ENDPOINT` / `TRACE_BACKEND_AUTH_HEADER` unset | Export both env vars before `docker compose up`; inspect `docker compose logs otel-collector` |
| Traces missing in backend | backend auth/URL; `docker compose logs otel-collector \| grep -i otlphttp` | Verify endpoint path (`/api/otlp`) and token; test with `debug` exporter |
| Prometheus target DOWN | `curl http://127.0.0.1:8889/metrics` from host; overlay network membership | Ensure both services are on the compose `backend` network and start the overlay |
| Alert fires on DLQ | `/health/worker` and `deploy/backup/README.md` + operations runbook DLQ section | Fix root cause, then replay through `POST /api/v1/projects/{projectId}/ops/dead-letters/replay` |
