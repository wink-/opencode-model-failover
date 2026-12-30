---
type: System
title: "opencode-model-failover architecture"
description: "Components, event flow, routing rules and safety boundaries of the OpenCode model failover plugin."
tags: [architecture, opencode, plugin]
status: draft
---

# Overview

`opencode-model-failover` is an OpenCode V2 **server plugin** (`Plugin.define({ id: "opencode.model-failover" })`). It subscribes to the server event stream, tracks one execution per session, and calls `ctx.session.switchModel` once when a terminal strong provider failure satisfies all guards. It never calls `ctx.session.prompt` and registers no HTTP or retry hooks. Its only other registered surface is a read-only status tool.

## Components

| Component | Responsibility | Location |
| --- | --- | --- |
| Plugin entry | Validates options at setup, logs load state and notices, attaches the event handler, returns the cleanup that disposes it | `index.ts` |
| Options and parser | Validates chains (first-`/` split, variant after `#`), allow/deny lists, error triggers, numeric bounds; rejects unknown keys, reserved agent keys and malformed entries; normalizes model refs and variants; computes load notices | `logic.ts` |
| Error classifier | Recognizes the default strong provider error types (or configured overrides) against the known 2.6.x vocabulary | `logic.ts` |
| Event state machine | Tracks execution → latest step → same-step failure → execution failure; invalidates on retry/input/model/agent/success/interrupt/archive/move; dedupes by `durable.seq`; sweeps stale executions by TTL | `logic.ts` |
| Switch guard | Checks location ownership, allowlists, TTL, conservative provider/model scope, model availability, two fresh session reads with error handling, then one switch with verify-once on write failure | `logic.ts` |
| Stream health | Resubscribes with capped backoff when the event stream ends or throws; counts restarts; aborts on unload | `logic.ts` |
| Counters and status | Reason-code counters and gauges per plugin instance; `model_failover_status` tool (text/JSON) registered through `ctx.tool.transform` when available | `logic.ts` |
| Tests | 40 unit tests covering options, errors, chains, state machine, location, session guards, dedupe, cancellation, write uncertainty, stream restarts, counters and the status tool | `logic.test.ts`, `status.test.ts` |
| Isolated load | Disposable OpenCode server check: plugin active, status tool listed, invalid options rejected at load | `scripts/isolated-load.sh` |

## Event and data flow

1. Server emits location-scoped session events (`session.execution.started`, `session.step.started`, `session.step.failed`, `session.execution.failed`, plus invalidation events).
2. The handler ignores events outside its location or with a stale/duplicate per-session `durable.seq`.
3. A terminal failure is actionable only when the step failure arrived before it, it matches the current execution's latest step and both step/execution errors are configured triggers.
4. Routing picks the next chain entry after the current exact provider/model/variant (never wrapping), skipping unavailable models/variants and the failing provider pool for provider-scoped errors. Same-provider fallback requires both the step and the execution error to be model/route-scoped.
5. A fresh `session.get` is checked against the failed step (explicit agent/model/variant, location, failed outcome, idle/busy timestamps, no archive), then re-read once before `switchModel`. A read error is counted (`session_read_error`) and fails closed.
6. One switch per failed execution; invalidation events cancel pending attempts; TTL and disposal cancel stale work. Logs emit only agent/model refs and reason codes.
7. Every outcome is counted by reason code and exposed by the status tool; the text and JSON output never include session ids, prompts, credentials or provider bodies (session allow/deny lists are reported as counts).

## Boundaries

- No credentials or secrets; no prompts, no network, no persistence beyond process memory (counters included).
- A write failure is verified once against the session and never retried or rolled back.
- OpenCode's `experimental.model.resolve`/retry hooks and HTTP request mutation are not used.
- The status tool is read-only and registered only when the host provides `ctx.tool.transform`; failover works without it.
