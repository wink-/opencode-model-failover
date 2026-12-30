---
type: Decision
title: "Failover trigger and safety decisions"
description: "Why the plugin uses strong provider errors, per-agent chains, an execution state machine and switch-only behavior."
tags: [decision, routing, safety]
status: draft
---

# Decision: strong-error, switch-only failover with per-agent chains

## Context

OpenCode sessions store one selected model and have no built-in cross-provider fallback list. Provider failures arrive as normalized `Session.StructuredError` values, and transient failures are already retried by OpenCode.

## Decision

- Trigger only on strong, non-transient provider failures: quota/plan/budget/go/chatgpt types, `provider.auth`, `provider.no-route`, `provider.unsupported-operation` (configurable via `errors`).
- Use ordered `provider/model[#variant]` chains per agent with optional default, allow/deny lists and empty-chain disable. Parse refs with OpenCode's own split (provider ends at the first `/`, variant starts at the first `#` after it) so model ids containing `/` are configurable.
- Require a full execution → step → step-failure → execution-failure match and fresh session verification; invalidate on any signal of newer work.
- Switch once and leave the session idle; never auto-prompt, retry or mutate HTTP/retry behavior.
- Treat provider-scoped errors as skipping remaining models of the same provider; allow same-provider fallback only when both the step and the execution error are model/route-scoped.
- Keep logs to reason codes and model refs only.

## 2026-12-30 hardening decisions

- **Status tool is read-only and id-free.** `model_failover_status` reports configuration and reason-code counters through `ctx.tool.transform` (present in 2.6.7, confirmed by an isolated server load). Session allow/deny lists are shown as counts so no session id ever leaves the plugin. Without a tool registry the plugin logs why and continues; failover never depends on it.
- **A dead event subscription is restarted, not mourned.** The previous behavior logged once and stopped failover until reload. Resubscribing cannot cause an extra switch because replayed events are dropped by `durable.seq` and bounded by the TTL; backoff is capped (1 s → 60 s) and unload aborts it.
- **Silent skips became counters, not log noise.** Policy outcomes (excluded, not allowlisted, no chain, no target) stay off the log but are visible in the status tool; new failure paths (`session_read_error`, `handler_error`, stream restarts) are logged because they indicate a broken environment.
- **`default` without `allowAgents` keeps applying to every non-excluded agent** to stay backward compatible with deployed configs, but it is now stated in the README and logged as `notice default_chain_without_allowAgents` at load so the operator sees the actual scope.
- **Malformed list entries fail at load instead of never matching.** A padded `errors` entry or a blank session id used to be accepted and silently never match; it is now rejected with the option name. Types outside the known 2.6.x vocabulary are accepted with a notice, because newer hosts may add types.
- **Conservative mixed scopes.** When the step and execution errors differ, the provider is treated as exhausted; the previous behavior followed the execution error alone and could fall back onto a provider whose quota had just failed.

## Consequences

- A failed turn is not automatically resumed; the next user/agent message uses the new model.
- Misconfigured or ambiguous state fails closed (no switch).
- Chains must include the current model for it to be actionable; silent wrapping is avoided.
- Counters are per plugin instance and reset on reload; they are a diagnostic aid, not an audit log.
- The provider-scoped/model-scoped classification is fixed in code; `errors` cannot change it.
