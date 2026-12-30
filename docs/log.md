# Documentation Update Log

## 2026-12-30
* **Update**: Added the read-only `model_failover_status` tool (configuration, chains, reason-code counters, last event/switch time; no ids) and verified its registration on an isolated OpenCode 2.6.7 server.
* **Fix**: Model references with slashes in the model id (OpenRouter/Vercel-style) were rejected; refs now split on the first `/` like OpenCode's `Model.Ref.parse`.
* **Fix**: Options fail closed at load for `#` in provider ids, unknown model-ref fields, the reserved `__proto__` agent key, padded/blank list entries and malformed `errors` types; notices for `default` without `allowAgents` and unknown error types.
* **Fix**: Stream end/error now resubscribes with capped backoff; `session.get` failures and unexpected handler errors are logged and counted; in-flight attempts cannot write after unload; stale executions are swept; mixed error scopes never fall back onto the failing provider; `switch failed` log line carries agent, models and trigger.
* **Update**: README verification status and failure-mode/limit table; 40 Bun tests; `scripts/isolated-load.sh` added; eval criteria gained an observability criterion.

## 2026-12-28
* **Update**: Reconciled workspace/eval/registry with the installed homepc plugin; 19 Bun tests pass, isolated live deployment recorded; stage evaluated.

## 2026-12-26
* **Creation**: Initialized the opencode-model-failover plugin, tests and documentation.
