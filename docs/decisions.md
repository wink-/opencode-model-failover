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
- Use ordered `provider/model[#variant]` chains per agent with optional default, allow/deny lists and empty-chain disable.
- Require a full execution → step → step-failure → execution-failure match and fresh session verification; invalidate on any signal of newer work.
- Switch once and leave the session idle; never auto-prompt, retry or mutate HTTP/retry behavior.
- Treat provider-scoped errors as skipping remaining models of the same provider; allow same-provider fallback for model/route-scoped errors.
- Keep logs to reason codes and model refs only.

## Consequences

- A failed turn is not automatically resumed; the next user/agent message uses the new model.
- Misconfigured or ambiguous state fails closed (no switch).
- Chains must include the current model for it to be actionable; silent wrapping is avoided.
