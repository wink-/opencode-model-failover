---
type: System
title: "opencode-model-failover architecture"
description: "Components, event flow, routing rules and safety boundaries of the OpenCode model failover plugin."
tags: [architecture, opencode, plugin]
status: draft
---

# Overview

`opencode-model-failover` is an OpenCode V2 **server plugin** (`Plugin.define({ id: "opencode.model-failover" })`). It subscribes to the server event stream, tracks one execution per session, and calls `ctx.session.switchModel` once when a terminal strong provider failure satisfies all guards. It never calls `ctx.session.prompt` and registers no HTTP or retry hooks.

## Components

| Component | Responsibility | Location |
| --- | --- | --- |
| Plugin entry | Validates options at setup, attaches the event handler, logs load state | `index.ts` |
| Options and parser | Validates chains, allow/deny lists, error triggers, numeric bounds; normalizes model refs and variants | `logic.ts` |
| Error classifier | Recognizes the default strong provider error types (or configured overrides) | `logic.ts` |
| Event state machine | Tracks execution → latest step → same-step failure → execution failure; invalidates on retry/input/model/agent/success/interrupt/archive/move | `logic.ts` |
| Switch guard | Checks location ownership, allowlists, TTL, model availability, fresh session match and a second read before one switch | `logic.ts` |
| Tests | 19 unit tests covering options, errors, chains, state machine, location, session guards, dedupe, cancellation and write uncertainty | `logic.test.ts` |

## Event and data flow

1. Server emits location-scoped session events (`session.execution.started`, `session.step.started`, `session.step.failed`, `session.execution.failed`, plus invalidation events).
2. The handler ignores events outside its location or with a stale/duplicate per-session `durable.seq`.
3. A terminal failure is actionable only when it matches the current execution's latest step and both step/execution errors are configured triggers.
4. Routing picks the next chain entry after the current exact provider/model/variant (never wrapping), skipping unavailable models/variants and the failing provider pool for provider-scoped errors.
5. A fresh `session.get` is checked against the failed step (explicit agent/model/variant, location, failed outcome, idle/busy timestamps, no archive), then re-read once before `switchModel`.
6. One switch per failed execution; invalidation events cancel pending attempts; TTL and disposal cancel stale work. Logs emit only agent/model refs and reason codes.

## Boundaries

- No credentials or secrets; no prompts, no network, no persistence beyond process memory.
- A write failure is verified once against the session and never retried or rolled back.
- OpenCode's `experimental.model.resolve`/retry hooks and HTTP request mutation are not used.
