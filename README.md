# opencode-model-failover

OpenCode V2 server plugin that switches a failed session to the next model in a per-agent ordered fallback chain after **strong** provider failures. Switch-only: it never sends prompts, never touches HTTP/retry behavior, and leaves the session idle for the next turn.

Built and verified against OpenCode **2.6.7** V2 plugin contracts. See [Verification status](#verification-status) for what is live-verified and what is contract-tested only.

## Failover errors (default)

`provider.quota`, `provider.go-active`, `provider.go-access`, `provider.go-limit`, `provider.free-limit`, `provider.budget-limit`, `provider.model-budget-limit`, `provider.chatgpt-limit`, `provider.chatgpt-workspace-limit`, `provider.auth`, `provider.no-route`, `provider.unsupported-operation`.

Transient errors (`provider.rate-limit`, `provider.timeout`, `provider.transport`, `provider.internal`, `provider.unknown`, `provider.invalid-output`), request/policy errors (`provider.invalid-request`, `provider.content-filter`), permission/tool errors, retries that recover, and compaction failures are **not** failover triggers. Override with the `errors` option if needed; entries must be OpenCode's lowercase type strings (for example `provider.quota`). The provider-scoped versus model-scoped classification below is fixed and does not change with `errors`.

## How it works

It consumes the server-wide OpenCode event stream and only acts on the plugin instance that owns the event's location directory (workspace id must not conflict). It requires this exact chain for one execution:

`session.execution.started` → latest `session.step.started` (agent, model, assistantMessageID) → same-step `session.step.failed` (matching error) → matching `session.execution.failed` (matching error).

Any retry/new step, success, interrupt, new input, model or agent selection, archive, or move invalidates the candidate. A `session.execution.failed` that arrives before its `session.step.failed` is ignored. Per-session `durable.seq` is monotonic; processing is deduped by session + execution-start sequence, with a per-session in-flight latch that cancels stale work when invalidated. A TTL bounds stale state.

Before switching it re-reads the session: the explicit agent/model/variant must match the failed step, the session must be in the same location, `outcome === "failed"`, not archived, and its `time.idle` must match the failed execution timestamp within tolerance while `time.busy` is not newer than the failure. It re-reads once more before calling `switchModel`, skips if anything changed, checks the target is present in `ctx.model.list({types:["chat"]}).data` with `enabled`, `capabilities.tools` and the requested variant, and writes once. On write failure it verifies once and stops; it never retries or rolls back automatically. Logs contain only agent/model refs and reason codes — no session/message ids, prompts, credentials or provider bodies.

If the event subscription ends or throws, the plugin resubscribes with capped backoff (1 s doubling to 60 s) and counts restarts; replayed events are dropped by `durable.seq` and bounded by the TTL, so a restart cannot cause an extra switch.

## Configuration

Load the plugin from a local directory (`index.ts` and `logic.ts`) in global `opencode.json(c)`:

```jsonc
{
  "plugins": [
    {
      "package": "./plugins/model-failover",
      "options": {
        "dryRun": false,
        "agents": {
          "worker": ["provider-a/model-a#high", "provider-b/model-b#high"],
          "fixer": ["provider-a/model-c#high", "provider-b/model-b#high"]
        },
        "default": ["provider-a/model-a#high", "provider-b/model-b#high"],
        "allowAgents": ["worker", "fixer"],
        "allowSessions": ["ses_example"],
        "excludeSessions": ["ses_main"],
        "ttlMs": 900000,
        "timestampToleranceMs": 5000
      }
    }
  ]
}
```

| Option | Meaning |
| --- | --- |
| `agents`, `default` | Ordered `provider/model[#variant]` chains, split on the **first** `/` like OpenCode's own model parser, so model ids may contain `/` (`openrouter/anthropic/claude-sonnet-4#high`). `agents.<agent>` wins for that agent. `default` applies to agents without an own entry: only to `allowAgents` when that list is set, otherwise to every agent except `excludeAgents` (a `notice default_chain_without_allowAgents` line is logged at load). `[]` disables failover for that agent. Missing/inherited models, malformed/duplicate refs (duplicates are checked after variant normalization, across string and object forms), unknown option keys, reserved agent keys, padded/blank list entries, non-positive or non-finite bounds, and malformed `errors` types fail closed at load. |
| `allowAgents`, `allowSessions` | Optional allowlists (when set, only listed agents/sessions may be switched). An allowlist that contains an excluded id still excludes it. |
| `excludeAgents`, `excludeSessions` | Always deny listed agents/sessions; checked before the allowlists. |
| `errors` | Override the trigger error-type list (non-empty, lowercase OpenCode types). A type outside the 2.6.x vocabulary logs `notice unknown_error_type:<type>`. |
| `dryRun` | Log the intended switch without calling `switchModel`. |
| `ttlMs` (default 15 min), `timestampToleranceMs` (default 5 s) | Positive finite bounds for stale state and session timestamp matching. |

Selection never wraps: the current provider/model/variant must match an entry exactly (omitted variant equals the default variant, not any variant) and must not be last. For provider-scoped failures (`provider.quota`, `provider.auth`, budget/go/chatgpt limits) remaining candidates from the same provider are skipped; model/route-scoped failures (`provider.no-route`, `provider.unsupported-operation`) may fall through to another model on the same provider. When the step and execution errors differ in scope, the provider is treated as exhausted (no same-provider fallback).

## Status tool

When the host provides the 2.6.x tool registry (`ctx.tool.transform`; 2.6.7 does), the plugin registers a read-only `model_failover_status` tool (`format: "text" | "json"`) that reports: `dryRun`, the trigger error list, the configured chains (`agent → provider/model#variant`), allow/deny lists (session lists as **counts only**), `ttlMs`/`timestampToleranceMs`, load notices, and process-lifetime counters — events seen, stale events dropped, candidates seen, switches, switches verified after an uncertain write, dry-run intents, write failures, handler errors, stream restarts, tracked executions, skipped attempts by reason code, and the last event/switch time. It never returns session ids, prompts, credentials or provider bodies. Counters are per plugin instance (one per location) and reset when the plugin reloads. Registration is confirmed through `ctx.tool.list()` and logged as `status tool registered name=model_failover_status listed=true`; without a tool registry the plugin logs `status tool unavailable ... reason=no_tool_registry` and failover still works.

## Install and verify

1. Copy `index.ts` and `logic.ts` into a plugin directory, e.g. `~/.config/opencode/plugins/model-failover/`, or add the repository as a package plugin where supported.
2. Add the plugin entry to global `opencode.json(c)` and reload; verify with `GET /api/plugin?location[directory]=<dir>` that `opencode.model-failover` is active and that the server log shows `[model-failover] active ...` and `status tool registered ... listed=true`.
3. Watch the server log for `[model-failover] switched agent=... <from> -> <to> reason=...`.

Disable by removing the config entry (config reloads live, no restart), by setting `"dryRun": true`, or by emptying the chains (`"default": []` plus `"agents": {"<agent>": []}`). Use an isolated OpenCode server and sandboxed sessions before pointing it at real work.

### Isolated testing

```bash
bun test                                  # unit suite; no credentials or network
bash scripts/isolated-load.sh --fail-closed   # disposable OpenCode server (needs opencode >= 2.6.7 locally)
```

`isolated-load.sh` starts a throwaway `opencode serve` under a temp `HOME`/`XDG_*` on a free loopback port with only this plugin configured and passes when the server lists `opencode.model-failover` active, logs the `active` line and confirms the status tool; with `--fail-closed` it also restarts with a duplicate chain entry and requires the plugin to be rejected at load while the server keeps running. Nothing of the host's own OpenCode config or data is touched.

## Failure modes and limits

| Situation | Behavior |
| --- | --- |
| `switchModel` throws | The session is read once; if it already holds the target the switch is logged `switched ... reason=<trigger>_write_uncertain_verified` and counted as verified, otherwise `switch failed agent=... <from> -> <to> reason=<trigger> write=error`. No retry, no rollback; the session stays on its previous model and the next turn uses it. The next *failed execution* is evaluated as a new candidate. |
| `session.get` throws | Skipped with `reason=session_read_error` (counted); nothing is written. |
| Session changed between the two reads | Skipped with `reason=session_changed`. |
| Target missing, disabled, without tools or without the variant | Skipped with `reason=target_unavailable` (`model_list_malformed` / `model_list_error` when the model list cannot be read). |
| Invalidation during a pending switch (new input, new execution, model/agent change, archive, move, interrupt) | The attempt is cancelled (`reason=attempt_cancelled`) before any write. |
| Event stream ends or errors | Resubscribed with capped backoff; logged as `event stream ended|error reason=...; resubscribing` and counted in `streamRestarts`. |
| Unexpected handler exception | Logged as `reason=handler_error` and counted; the stream keeps flowing. |
| Plugin unload / config reload | Pending attempts are cancelled and the status tool is disposed; no write happens after unload. Counters reset. |
| Events older than `ttlMs`, or a session idle for longer than `timestampToleranceMs` from the failure | Skipped with `reason=ttl_expired` / `session_mismatch`. |
| Policy: excluded or non-allowlisted session/agent, no chain, current model not in the chain or last in it | Skipped silently; visible only as reason-code counters in `model_failover_status`. |

Limits: the plugin does not resume the failed turn, does not parse provider bodies, does not change retry/HTTP behavior, and does not re-classify error scopes. Its counters live in process memory only.

## Verification status

- **Live-verified on an isolated OpenCode 2.6.7 server** (`scripts/isolated-load.sh`): the plugin loads through the V2 `Plugin.define` contract, `GET /api/plugin` reports it active, the `[model-failover] active` line is logged, the status tool registers through `ctx.tool.transform` and is listed by `ctx.tool.list()`, and invalid options are rejected at load (plugin status `failed`, server keeps running).
- **Contract-tested only**: the failure → `switchModel` path itself, including the `session.get` fields (`outcome`, `time.idle/busy/archived`), the `model.list` shape, `durable.seq` ordering, cancellation and stream restarts. These are covered by the Bun suite against the 2.6.7 declarations (`@opencode/schema` event manifest and session schema, `Model.Ref.parse`) and are not exercised end-to-end against a live provider failure in this repository's evidence.
- No credentials, network or provider bodies are used by the tests.

## Development

```bash
bun test          # 40 unit tests
bash eval/evaluate.sh
```

Source: `index.ts` (Plugin.define entry), `logic.ts` (validation, predicates, state machine, counters, status tool, handler/subscription), `logic.test.ts`, `status.test.ts`. Linux, macOS and Windows paths are normalized when matching locations. The plugin keeps no secrets and does not persist state beyond the process lifetime.
