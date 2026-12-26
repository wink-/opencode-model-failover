# opencode-model-failover

OpenCode V2 server plugin that switches a failed session to the next model in a per-agent ordered fallback chain after **strong** provider failures. Switch-only: it never sends prompts, never touches HTTP/retry behavior, and leaves the session idle for the next turn.

Tested against OpenCode 2.6.7 V2 plugin contracts.

## Failover errors (default)

`provider.quota`, `provider.go-active`, `provider.go-access`, `provider.go-limit`, `provider.free-limit`, `provider.budget-limit`, `provider.model-budget-limit`, `provider.chatgpt-limit`, `provider.chatgpt-workspace-limit`, `provider.auth`, `provider.no-route`, `provider.unsupported-operation`.

Transient errors (`provider.rate-limit`, `provider.timeout`, `provider.transport`, `provider.internal`, `provider.unknown`, `provider.invalid-output`), request/policy errors (`provider.invalid-request`, `provider.content-filter`), permission/tool errors, retries that recover, and compaction failures are **not** failover triggers. Override with the `errors` option if needed.

## How it works

It consumes the server-wide OpenCode event stream and only acts on the plugin instance that owns the event's location directory (workspace id must not conflict). It requires this exact chain for one execution:

`session.execution.started` → latest `session.step.started` (agent, model, assistantMessageID) → same-step `session.step.failed` (matching error) → matching `session.execution.failed` (matching error).

Any retry/new step, success, interrupt, new input, model or agent selection, archive, or move invalidates the candidate. Per-session `durable.seq` is monotonic; processing is deduped by session + execution-start sequence, with a per-session in-flight latch that cancels stale work when invalidated. A TTL bounds stale state.

Before switching it re-reads the session: the explicit agent/model/variant must match the failed step, the session must be in the same location, `outcome === "failed"`, not archived, and its `time.idle` must match the failed execution timestamp within tolerance while `time.busy` is not newer than the failure. It re-reads once more before calling `switchModel`, skips if anything changed, checks the target is present in `ctx.model.list({types:["chat"]}).data` with `enabled`, `capabilities.tools` and the requested variant, and writes once. On write failure it verifies once and stops; it never retries or rolls back automatically. Logs contain only agent/model refs and reason codes — no session/message ids, prompts, credentials or provider bodies.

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
| `agents`, `default` | Ordered `provider/model[#variant]` chains. `agents.<agent>` wins for that agent; `default` applies only to allowlisted agents (`allowAgents`) without an own entry. `[]` disables failover for that agent. Missing/inherited models, malformed/duplicate refs and unknown options fail closed. |
| `allowAgents`, `allowSessions` | Optional allowlists (when set, only listed agents/sessions may be switched). |
| `excludeAgents`, `excludeSessions` | Always deny listed agents/sessions. |
| `errors` | Override the trigger error-type list. |
| `dryRun` | Log the intended switch without calling `switchModel`. |
| `ttlMs` (default 15 min), `timestampToleranceMs` (default 5 s) | Bounds for stale state and session timestamp matching. |

Selection never wraps: the current provider/model/variant must match an entry exactly (omitted variant equals the default variant, not any variant) and must not be last. For provider-scoped failures (`provider.quota`, `provider.auth`, budget/go/chatgpt limits) remaining candidates from the same provider are skipped; model/route-scoped failures (`provider.no-route`, `provider.unsupported-operation`) may fall through to another model on the same provider.

## Install and verify

1. Copy `index.ts` and `logic.ts` into a plugin directory, e.g. `~/.config/opencode/plugins/model-failover/`, or add the repository as a package plugin where supported.
2. Add the plugin entry to global `opencode.json(c)` and reload; verify with `GET /api/plugin?location[directory]=<dir>` that `opencode.model-failover` is active.
3. Watch the server log for `[model-failover] switched agent=... <from> -> <to> reason=...`.

Disable by removing the config entry; no service restart is required for config changes. Use an isolated OpenCode server and sandboxed sessions before pointing it at real work.

## Development

```bash
bun test          # 19 unit tests (no credentials or network)
bash eval/evaluate.sh
```

Source: `index.ts` (Plugin.define entry), `logic.ts` (validation, predicates, state machine, handler/subscription), `logic.test.ts`. Linux, macOS and Windows paths are normalized when matching locations. The plugin keeps no secrets and does not persist state beyond the process lifetime.
