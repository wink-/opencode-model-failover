---
type: Project
title: "opencode-model-failover"
description: "OpenCode V2 server plugin: per-agent ordered model fallback chains for strong provider failures (quota, auth, no-route, unsupported operation)"
tags: [project, opencode, plugin, routing]
x-lab-owner: "Oracle"
x-lab-stage: evaluated
x-lab-target: "opencode-plugin"
x-lab-victory: "A strict, event-driven OpenCode V2 server plugin that switches approved sessions to the next usable model in a per-agent ordered chain after strong provider failures, with unit tests, isolated-server load verification, and safe failure/invalidation semantics"
x-lab-created: "2026-12-26T04:13:17Z"
x-lab-updated: "2026-12-30T03:55:00Z"
---

# opencode-model-failover

OpenCode V2 server plugin for per-agent ordered model fallback chains triggered by strong provider failures.

## Purpose

Keep an OpenCode session usable when its provider or model becomes unusable for a strong reason (quota/plan limits, auth, no route, unsupported operation) by moving it to the next configured model once the failure is terminal and verified.

## Scope

- Strong error classifier, per-agent ordered chains and allow/deny lists.
- Execution/step event state machine with invalidation, dedupe, TTL and location ownership.
- Fresh session validation, model availability checks, one switch per failed execution, switch-only behavior and reason-code-only logs.
- Read-only status tool and reason-code counters for diagnosability; stream restart handling.
- Unit tests, isolated server load check and documentation; no provider credentials, no automatic prompt/resume, no HTTP/retry mutation.

## Victory criteria

- The plugin passes its Bun unit suite and loads in an OpenCode 2.6.7 V2 server without errors.
- On an approved session with a verified terminal strong failure, it switches to the next usable configured model once and logs a reason code; it ignores non-trigger errors, mismatches, stale events and invalidated executions.
- The config fails closed on malformed/duplicate options and supports disabling with an empty chain.

## Non-goals

- Automatic retry/resume of failed turns, request rewriting, provider-specific quota parsing beyond OpenCode's normalized error types, or built-in model lists.
- Managing credentials or provider setup.

## Evaluation plan

- Objective checks: `curl https://...` not used; `bash scripts/test.sh` (`bun test`, 40 tests), `bash eval/evaluate.sh` (tests + OKF validation when the lab CLI is present), `bash scripts/isolated-load.sh --fail-closed` (disposable OpenCode 2.6.7 server when the binary is available locally).
- Judgment rubric: `eval/criteria.md`.
- Promotion target and deploy owner: `opencode-plugin`; install locally on a host's OpenCode config.

## Stage history

- 2026-12-26: Chartered and built from the OpenCode failover work; strong error triggers, generic chains, tests and docs; stage `lab`.
- 2026-12-28: Reconciled lab registry and workspace with the homepc deployment; Bun 19 tests pass, eval PASS, stage `evaluated`.
- 2026-12-30: Hardening pass: status tool, config validation edge cases, stream/execution robustness, failure-mode docs; Bun 40 tests pass, eval PASS, isolated 2.6.7 load PASS.
