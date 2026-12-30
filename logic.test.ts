import { describe, expect, test } from "bun:test"
import { attachFailover, createFailoverHandler, formatModel, isFailoverError, nextFallback, normalizeOptions, parseModelRef, sameModel, STRONG_ERROR_TYPES } from "./logic.ts"

const DIR = "C:\\Users\\demo"
const googleHelium = { providerID: "google-ai-plan", id: "gemini-helium", variant: "high" }
const googleNeon = { providerID: "google-ai-plan", id: "gemini-4-neon", variant: "high" }
const zai = { providerID: "zai-coding-plan", id: "glm-5.4", variant: "high" }
const astra = { providerID: "openai", id: "gpt-6.3-astra", variant: "high" }
const T0 = 1_000_000
const quotaError = { type: "provider.quota", status: 402, message: "quota", response: { body: '{"secret":"body"}' } }
const authError = { type: "provider.auth", status: 401, message: "unauthorized" }
const noRouteError = { type: "provider.no-route", message: "model unavailable" }
const unsupportedError = { type: "provider.unsupported-operation", message: "unsupported" }
const rateLimitError = { type: "provider.rate-limit", status: 429, message: "slow down" }
const otherError = { type: "provider.internal", status: 500, message: "boom" }

const evBase = (type: string, data: any, id: string, created = T0, seq?: number) => ({
  id,
  created,
  type,
  location: { directory: DIR },
  durable: seq === undefined ? undefined : { aggregateID: "ses_1", seq },
  data,
})
const chain = ["google-ai-plan/gemini-helium#high", "zai-coding-plan/glm-5.4#high"]
const options = { agents: { worker: chain, fixer: chain }, allowAgents: ["worker", "fixer"], log: () => {} }

function makeCtx(initial: any = {}) {
  const session: any = {
    id: "ses_1",
    agent: "worker",
    model: googleHelium,
    outcome: "failed",
    location: { directory: DIR },
    time: { created: T0 - 1000, updated: T0, busy: T0 - 5000, idle: T0 },
    ...initial,
  }
  const calls: any[] = []
  const ctx: any = {
    location: { directory: DIR },
    options: {},
    session: {
      async get(input: any) { calls.push(["get", input]); return { ...session } },
      async switchModel(input: any) { calls.push(["switchModel", input]); session.model = input.model },
    },
    model: {
      async list(input?: any) {
        calls.push(["model.list", input])
        return { data: [
          { providerID: "google-ai-plan", id: "gemini-helium", enabled: true, capabilities: { tools: true }, variants: [{ id: "high" }] },
          { providerID: "google-ai-plan", id: "gemini-4-neon", enabled: true, capabilities: { tools: true }, variants: [{ id: "high" }] },
          { providerID: "zai-coding-plan", id: "glm-5.4", enabled: true, capabilities: { tools: true }, variants: [{ id: "high" }] },
          { providerID: "openai", id: "gpt-6.3-astra", enabled: true, capabilities: { tools: true }, variants: [{ id: "high" }] },
        ] }
      },
    },
    event: { subscribe() { return (async function* () {})() } },
    calls,
    sessionState: session,
  }
  return ctx
}

function makeHandler(ctx: any, opts: any = options) {
  const logs: string[] = []
  const handler = createFailoverHandler(ctx, { ...opts, log: (m: string) => logs.push(m), now: opts.now ?? (() => T0) })
  return { handler, logs }
}

async function runSequence(handler: any, opts: { agent?: string; model?: any; failedError?: any; stepError?: any; assistantId?: string; seqBase?: number; created?: number } = {}) {
  const agent = opts.agent ?? "worker"
  const model = opts.model ?? googleHelium
  const failedError = opts.failedError ?? quotaError
  const stepError = opts.stepError ?? failedError
  const assistantId = opts.assistantId ?? "msg_a"
  const seqBase = opts.seqBase ?? 1
  const created = opts.created ?? T0
  await handler.handleEvent(evBase("session.execution.started", { sessionID: "ses_1" }, "evt_exec_start", created - 100, seqBase))
  await handler.handleEvent(evBase("session.step.started", { sessionID: "ses_1", assistantMessageID: assistantId, agent, model, started: created - 50 }, "evt_step_start", created - 50, seqBase + 1))
  await handler.handleEvent(evBase("session.step.failed", { sessionID: "ses_1", assistantMessageID: assistantId, error: stepError }, "evt_step_failed", created - 10, seqBase + 2))
  return handler.handleEvent(evBase("session.execution.failed", { sessionID: "ses_1", error: failedError }, "evt_exec_failed", created, seqBase + 3))
}

describe("strong failover errors", () => {
  test("recognizes the configured strong types and rejects transient/unknown errors by default", () => {
    const opts = normalizeOptions({})
    for (const type of STRONG_ERROR_TYPES) expect(isFailoverError({ type }, opts.errors)).toBe(true)
    expect(isFailoverError(rateLimitError, opts.errors)).toBe(false)
    expect(isFailoverError(otherError, opts.errors)).toBe(false)
    expect(isFailoverError(undefined, opts.errors)).toBe(false)
    expect(isFailoverError({ message: "no type" }, opts.errors)).toBe(false)
    expect(isFailoverError({ type: "provider.auth" }, new Set(["provider.quota"]))).toBe(false)
  })
})

describe("options validation", () => {
  test("accepts arbitrary per-agent chains, default, allowlists, errors override and bounds", () => {
    const c = normalizeOptions({
      dryRun: true,
      default: ["opencode/a", "zai-coding-plan/glm-5.4#high"],
      agents: { worker: ["google-ai-plan/gemini-helium#high", "zai-coding-plan/glm-5.4#high"], disabled: [] },
      allowAgents: ["worker"],
      allowSessions: ["ses_1"],
      excludeSessions: ["ses_main"],
      excludeAgents: ["build"],
      errors: ["provider.auth"],
      ttlMs: 60000,
      timestampToleranceMs: 1000,
    })
    expect(c.dryRun).toBe(true)
    expect(c.defaultChain).toEqual([{ providerID: "opencode", id: "a" }, zai])
    expect(c.agents.worker).toEqual([googleHelium, zai])
    expect(c.agents.disabled).toEqual([])
    expect(c.errors.has("provider.auth")).toBe(true)
    expect(c.errors.has("provider.quota")).toBe(false)
    expect(c.allowSessions?.has("ses_1")).toBe(true)
  })
  test("rejects malformed refs, duplicates, empty errors, bad ids, bounds and unknown options", () => {
    expect(() => normalizeOptions({ agents: { worker: ["not a model"] } })).toThrow(/invalid model reference/)
    expect(() => normalizeOptions({ agents: { worker: ["a/b", "a/b"] } })).toThrow(/duplicate model/)
    expect(() => normalizeOptions({ agents: { worker: "a/b" } })).toThrow(/expected an array/)
    expect(() => normalizeOptions({ errors: [] })).toThrow(/errors must not be empty/)
    expect(() => normalizeOptions({ bogus: true })).toThrow(/unknown option/)
    expect(() => normalizeOptions({ ttlMs: 0 })).toThrow(/ttlMs/)
    expect(() => normalizeOptions({ allowAgents: "worker" })).toThrow(/allowAgents/)
  })
  test("variant omitted equals default, not any variant", () => {
    expect(sameModel({ providerID: "p", id: "m" }, { providerID: "p", id: "m", variant: "default" })).toBe(true)
    expect(sameModel({ providerID: "p", id: "m", variant: "high" }, { providerID: "p", id: "m" })).toBe(false)
    expect(sameModel({ providerID: "p", id: "m", variant: "low" }, { providerID: "p", id: "m", variant: "high" })).toBe(false)
  })
})

describe("nextFallback", () => {
  test("provider-scoped errors skip same-provider entries; model-scoped errors may use them", () => {
    expect(nextFallback(googleHelium, [googleHelium, googleNeon, zai], "provider.quota")).toEqual(zai)
    expect(nextFallback(googleHelium, [googleHelium, googleNeon], "provider.quota")).toBeUndefined()
    expect(nextFallback(googleHelium, [googleHelium, googleNeon], "provider.no-route")).toEqual(googleNeon)
    expect(nextFallback(googleHelium, [googleHelium, googleNeon, zai], "provider.unsupported-operation")).toEqual(googleNeon)
  })
  test("off-list, last and empty chains do nothing; never wraps", () => {
    expect(nextFallback(zai, [googleHelium, googleNeon, zai], "provider.auth")).toBeUndefined()
    expect(nextFallback(astra, [googleHelium, zai], "provider.quota")).toBeUndefined()
    expect(nextFallback(googleHelium, [googleHelium], "provider.quota")).toBeUndefined()
    expect(nextFallback(undefined, [googleHelium, zai], "provider.quota")).toBeUndefined()
  })
})

describe("handler", () => {
  test("switches a failed worker on strong quota error, leaves idle, no IDs/bodies in logs", async () => {
    const ctx = makeCtx()
    const { handler, logs } = makeHandler(ctx)
    expect(await runSequence(handler)).toBe(true)
    expect(ctx.sessionState.model).toEqual(zai)
    expect(ctx.calls.filter(([n]) => n === "switchModel")).toHaveLength(1)
    expect(ctx.calls.filter(([n]) => n === "get")).toHaveLength(2)
    const log = logs.join("\n")
    expect(log).toContain("switched agent=worker google-ai-plan/gemini-helium#high -> zai-coding-plan/glm-5.4#high reason=provider.quota_402")
    expect(log).not.toContain("ses_1")
    expect(log).not.toContain("msg_a")
    expect(log).not.toContain("secret")
  })
  test("handles auth/no-route/unsupported-operation triggers; ignores rate-limit and internal", async () => {
    for (const err of [authError, noRouteError, unsupportedError]) {
      const ctx = makeCtx()
      const h = makeHandler(ctx, { ...options, agents: { worker: ["google-ai-plan/gemini-helium#high", "openai/gpt-6.3-astra#high"] } }).handler
      expect(await runSequence(h, { failedError: err })).toBe(true)
      expect(ctx.sessionState.model).toEqual(astra)
    }
    for (const err of [rateLimitError, otherError]) {
      const ctx = makeCtx()
      const h = makeHandler(ctx).handler
      expect(await runSequence(h, { failedError: err })).toBe(false)
      expect(ctx.sessionState.model).toEqual(googleHelium)
    }
  })
  test("default chain applies only to allowlisted opted-in agents; [] disables; exclusions win", async () => {
    const opts = { agents: { fixer: [googleHelium, zai] }, default: [googleHelium, zai], allowAgents: ["worker", "fixer"], log: () => {} }
    const ctx = makeCtx()
    const h = createFailoverHandler(ctx, { ...opts, now: () => T0, log: () => {} })
    expect(await runSequence(h)).toBe(true)
    const ctx2 = makeCtx()
    const h2 = createFailoverHandler(ctx2, { ...opts, allowAgents: ["fixer"], now: () => T0, log: () => {} })
    expect(await runSequence(h2)).toBe(false)
    const ctx3 = makeCtx()
    const h3 = createFailoverHandler(ctx3, { agents: { worker: [] }, default: [googleHelium, zai], allowAgents: ["worker"], now: () => T0, log: () => {} })
    expect(await runSequence(h3)).toBe(false)
    const ctx4 = makeCtx()
    const h4 = createFailoverHandler(ctx4, { ...options, excludeSessions: ["ses_1"], now: () => T0, log: () => {} })
    expect(await runSequence(h4)).toBe(false)
    const ctx5 = makeCtx()
    const h5 = createFailoverHandler(ctx5, { ...options, allowSessions: ["other"], now: () => T0, log: () => {} })
    expect(await runSequence(h5)).toBe(false)
    const ctx6 = makeCtx()
    const h6 = createFailoverHandler(ctx6, { ...options, excludeAgents: ["worker"], now: () => T0, log: () => {} })
    expect(await runSequence(h6)).toBe(false)
  })
  test("requires execution.started -> step.started -> same step.failed -> execution.failed", async () => {
    const ctx = makeCtx()
    const h = makeHandler(ctx).handler
    // execution.failed with no failed step (e.g., compaction failure)
    await h.handleEvent(evBase("session.execution.started", { sessionID: "ses_1" }, "s", T0 - 100, 1))
    expect(await h.handleEvent(evBase("session.execution.failed", { sessionID: "ses_1", error: quotaError }, "ef", T0, 2))).toBe(false)
    // mismatched assistantMessageID
    const ctx2 = makeCtx()
    const h2 = makeHandler(ctx2).handler
    await h2.handleEvent(evBase("session.execution.started", { sessionID: "ses_1" }, "s", T0 - 100, 1))
    await h2.handleEvent(evBase("session.step.started", { sessionID: "ses_1", assistantMessageID: "a", agent: "worker", model: googleHelium }, "st", T0 - 50, 2))
    await h2.handleEvent(evBase("session.step.failed", { sessionID: "ses_1", assistantMessageID: "b", error: quotaError }, "sf", T0 - 10, 3))
    expect(await h2.handleEvent(evBase("session.execution.failed", { sessionID: "ses_1", error: quotaError }, "ef", T0, 4))).toBe(false)
    // non-trigger step failure
    const ctx3 = makeCtx()
    expect(await runSequence(makeHandler(ctx3).handler, { stepError: rateLimitError, failedError: quotaError })).toBe(false)
  })
  test("invalidates on retry/new step, success, interrupt, input, model/agent change, archive, move", async () => {
    const invalids: [string, any][] = [
      ["session.step.started", { sessionID: "ses_1", assistantMessageID: "msg_b", agent: "worker", model: googleHelium }],
      ["session.execution.succeeded", { sessionID: "ses_1" }],
      ["session.execution.interrupted", { sessionID: "ses_1", reason: "user" }],
      ["session.inbox.delivered", { sessionID: "ses_1", inboxID: "in_1" }],
      ["session.inbox.enqueued", { sessionID: "ses_1", inboxID: "in_2", item: {} }],
      ["session.model.selected", { sessionID: "ses_1", model: googleHelium }],
      ["session.agent.selected", { sessionID: "ses_1", agent: "worker" }],
      ["session.archived", { sessionID: "ses_1" }],
      ["session.moved", { sessionID: "ses_1", location: { directory: DIR } }],
    ]
    for (const [type, data] of invalids) {
      const ctx = makeCtx()
      const h = makeHandler(ctx).handler
      await h.handleEvent(evBase("session.execution.started", { sessionID: "ses_1" }, "s", T0 - 100, 1))
      await h.handleEvent(evBase("session.step.started", { sessionID: "ses_1", assistantMessageID: "msg_a", agent: "worker", model: googleHelium }, "st", T0 - 50, 2))
      await h.handleEvent(evBase("session.step.failed", { sessionID: "ses_1", assistantMessageID: "msg_a", error: quotaError }, "sf", T0 - 10, 3))
      await h.handleEvent(evBase(type, data, "inv", T0 - 5, 4))
      expect(await h.handleEvent(evBase("session.execution.failed", { sessionID: "ses_1", error: quotaError }, "ef", T0, 5))).toBe(false)
      expect(ctx.calls.filter(([n]) => n === "switchModel")).toHaveLength(0)
    }
  })
  test("dedupes by session + execution.started.durable.seq and monotonic seq", async () => {
    const ctx = makeCtx()
    const h = makeHandler(ctx).handler
    expect(await runSequence(h)).toBe(true)
    // replay old failure seq
    expect(await h.handleEvent(evBase("session.execution.failed", { sessionID: "ses_1", error: quotaError }, "ef", T0, 4))).toBe(false)
    expect(ctx.calls.filter(([n]) => n === "switchModel")).toHaveLength(1)
    // duplicate failures within same execution even with a newer seq after terminal state
    expect(await h.handleEvent(evBase("session.execution.failed", { sessionID: "ses_1", error: quotaError }, "ef2", T0, 5))).toBe(false)
    expect(ctx.calls.filter(([n]) => n === "switchModel")).toHaveLength(1)
  })
  test("location ownership and workspace ambiguity reject events", async () => {
    const ctx = makeCtx()
    const h = makeHandler(ctx).handler
    await h.handleEvent({ ...evBase("session.execution.started", { sessionID: "ses_1" }, "s", T0 - 100, 1), location: { directory: "C:\\Users\\other" } })
    await h.handleEvent(evBase("session.step.started", { sessionID: "ses_1", assistantMessageID: "msg_a", agent: "worker", model: googleHelium }, "st", T0 - 50, 2))
    await h.handleEvent(evBase("session.step.failed", { sessionID: "ses_1", assistantMessageID: "msg_a", error: quotaError }, "sf", T0 - 10, 3))
    expect(await h.handleEvent(evBase("session.execution.failed", { sessionID: "ses_1", error: quotaError }, "ef", T0, 4))).toBe(false)
    const ctx2 = makeCtx()
    ctx2.location = { directory: DIR, workspaceID: "ws_a" }
    const h2 = makeHandler(ctx2).handler
    await h2.handleEvent({ ...evBase("session.execution.started", { sessionID: "ses_1" }, "s", T0 - 100, 1), location: { directory: DIR, workspaceID: "ws_b" } })
    expect(ctx2.calls.filter(([n]) => n === "switchModel")).toHaveLength(0)
  })
  test("session checks: explicit model/agent, outcome failed, idle/busy timestamps, no archive, location", async () => {
    const bad: any[] = [
      { model: undefined },
      { agent: "other" },
      { outcome: "succeeded" },
      { location: { directory: "C:\\Users\\other" } },
      { time: { created: T0 - 1000, updated: T0, busy: T0 - 5000, idle: T0, archived: T0 } },
      { time: { created: T0 - 1000, updated: T0, busy: T0 - 5000 } },
      { time: { created: T0 - 1000, updated: T0, busy: T0 + 10, idle: T0 } },
      { time: { created: T0 - 1000, updated: T0, busy: T0 - 5000, idle: T0 - 60000 } },
    ]
    for (const patch of bad) {
      const ctx = makeCtx(patch)
      const h = makeHandler(ctx).handler
      expect(await runSequence(h)).toBe(false)
      expect(ctx.calls.filter(([n]) => n === "switchModel")).toHaveLength(0)
    }
  })
  test("skips manual change between reads, TTL expiry, malformed/missing/disabled/no-tool target", async () => {
    const ctx = makeCtx()
    let gets = 0
    const origGet = ctx.session.get
    ctx.session.get = async (input: any) => {
      gets++
      const s = await origGet(input)
      if (gets === 2) return { ...s, model: astra }
      return s
    }
    expect(await runSequence(makeHandler(ctx).handler)).toBe(false)
    const ctxTtl = makeCtx()
    const hTtl = createFailoverHandler(ctxTtl, { ...options, now: () => T0 + 900_000, ttlMs: 60_000 })
    expect(await runSequence(hTtl)).toBe(false)
    const listCases: any[] = [
      undefined, null, { data: null }, { data: "nope" },
      { data: [{ providerID: "google-ai-plan", id: "gemini-helium", enabled: true, capabilities: { tools: true }, variants: [{ id: "high" }] }] },
      { data: [{ providerID: "zai-coding-plan", id: "glm-5.4", enabled: false, capabilities: { tools: true }, variants: [{ id: "high" }] }] },
      { data: [{ providerID: "zai-coding-plan", id: "glm-5.4", enabled: true, capabilities: { tools: false }, variants: [{ id: "high" }] }] },
      { data: [{ providerID: "zai-coding-plan", id: "glm-5.4", enabled: true, capabilities: { tools: true }, variants: [{ id: "low" }] }] },
    ]
    for (const listResult of listCases) {
      const c = makeCtx()
      c.model.list = async () => listResult as any
      expect(await runSequence(makeHandler(c).handler)).toBe(false)
      expect(c.calls.filter(([n]) => n === "switchModel")).toHaveLength(0)
    }
  })
  test("write uncertainty verifies once and stops; no retry; dryRun logs without switch", async () => {
    const ctx = makeCtx()
    let attempts = 0
    ctx.session.switchModel = async (input: any) => { attempts++; ctx.sessionState.model = input.model; throw new Error("secret") }
    expect(await runSequence(makeHandler(ctx).handler)).toBe(true)
    expect(attempts).toBe(1)
    expect(ctx.calls.filter(([n]) => n === "get")).toHaveLength(3)
    const ctxFail = makeCtx()
    let attempts2 = 0
    ctxFail.session.switchModel = async () => { attempts2++; throw new Error("secret") }
    const { handler: hFail, logs: logsFail } = makeHandler(ctxFail)
    expect(await runSequence(hFail)).toBe(false)
    expect(attempts2).toBe(1)
    expect(logsFail.join("\n")).toContain("switch failed agent=worker google-ai-plan/gemini-helium#high -> zai-coding-plan/glm-5.4#high reason=provider.quota_402 write=error")
    expect(logsFail.join("\n")).not.toContain("secret")
    expect(hFail.status().stats.writeFailures).toBe(1)
    const ctxDry = makeCtx()
    const { handler: hDry, logs: logsDry } = makeHandler(ctxDry, { ...options, dryRun: true })
    expect(await runSequence(hDry)).toBe(true)
    expect(ctxDry.calls.filter(([n]) => n === "switchModel")).toHaveLength(0)
    expect(logsDry.join("\n")).toContain("dryRun agent=worker would switch")
  })
  test("invalidation during pending switch cancels stale work", async () => {
    const ctx = makeCtx()
    let release!: (v: any) => void
    const gate = new Promise<any>((r) => { release = r })
    ctx.model.list = () => gate
    const h = makeHandler(ctx).handler
    await h.handleEvent(evBase("session.execution.started", { sessionID: "ses_1" }, "s", T0 - 100, 1))
    await h.handleEvent(evBase("session.step.started", { sessionID: "ses_1", assistantMessageID: "msg_a", agent: "worker", model: googleHelium }, "st", T0 - 50, 2))
    await h.handleEvent(evBase("session.step.failed", { sessionID: "ses_1", assistantMessageID: "msg_a", error: quotaError }, "sf", T0 - 10, 3))
    const pending = h.handleEvent(evBase("session.execution.failed", { sessionID: "ses_1", error: quotaError }, "ef", T0, 4))
    await Promise.resolve()
    await h.handleEvent(evBase("session.inbox.delivered", { sessionID: "ses_1", inboxID: "in_1" }, "inv", T0 - 1, 5))
    release({ data: [] })
    expect(await pending).toBe(false)
    expect(ctx.calls.filter(([n]) => n === "switchModel")).toHaveLength(0)
  })
  test("only one hop per execution; a new execution can switch again only from a listed model", async () => {
    const ctx = makeCtx()
    const h = makeHandler(ctx).handler
    expect(await runSequence(h)).toBe(true)
    expect(ctx.sessionState.model).toEqual(zai)
    // second execution starts on fallback (last in chain) -> no further switch
    ctx.sessionState.agent = "worker"
    await h.handleEvent(evBase("session.execution.started", { sessionID: "ses_1" }, "s2", T0 - 1, 10))
    await h.handleEvent(evBase("session.step.started", { sessionID: "ses_1", assistantMessageID: "msg_b", agent: "worker", model: zai }, "st2", T0 - 1, 11))
    await h.handleEvent(evBase("session.step.failed", { sessionID: "ses_1", assistantMessageID: "msg_b", error: quotaError }, "sf2", T0, 12))
    expect(await h.handleEvent(evBase("session.execution.failed", { sessionID: "ses_1", error: quotaError }, "ef2", T0, 13))).toBe(false)
    expect(ctx.calls.filter(([n]) => n === "switchModel")).toHaveLength(1)
  })
})

describe("attachFailover", () => {
  test("subscribes to events and handles until disposed", async () => {
    let received: string[] = []
    const ctx: any = {
      location: { directory: DIR },
      session: {
        state: { id: "ses_1", agent: "worker", model: googleHelium, outcome: "failed", location: { directory: DIR }, time: { created: T0 - 1000, updated: T0, busy: T0 - 5000, idle: T0 } },
        async get() { return { ...this.state } },
        async switchModel(input: any) { received.push(input.model.providerID); this.state.model = input.model },
      },
      event: {
        subscribe(opts: any) {
          expect(opts.types).toContain("session.execution.started")
          expect(opts.types).toContain("session.step.started")
          expect(opts.types).toContain("session.step.failed")
          expect(opts.types).toContain("session.execution.failed")
          return (async function* () {
            yield evBase("session.execution.started", { sessionID: "ses_1" }, "s", T0 - 100, 1)
            yield evBase("session.step.started", { sessionID: "ses_1", assistantMessageID: "msg_a", agent: "worker", model: googleHelium }, "st", T0 - 50, 2)
            yield evBase("session.step.failed", { sessionID: "ses_1", assistantMessageID: "msg_a", error: quotaError }, "sf", T0 - 10, 3)
            yield evBase("session.execution.failed", { sessionID: "ses_1", error: quotaError }, "ef", T0, 4)
          })()
        },
      },
    }
    const dispose = attachFailover(ctx, { ...options, now: () => T0 })
    await new Promise((r) => setTimeout(r, 30))
    expect(received).toEqual(["zai-coding-plan"])
    dispose()
  })
})

describe("config validation hardening", () => {
  test("model ids may contain slashes: split on the first '/', variant at the first '#' (same as OpenCode Model.Ref.parse)", () => {
    expect(parseModelRef("openrouter/anthropic/claude-sonnet-4#high", "x")).toEqual({ providerID: "openrouter", id: "anthropic/claude-sonnet-4", variant: "high" })
    expect(parseModelRef(" openrouter/anthropic/claude-sonnet-4 ", "x")).toEqual({ providerID: "openrouter", id: "anthropic/claude-sonnet-4" })
    expect(parseModelRef("azure/deployments/gpt-4#default", "x")).toEqual({ providerID: "azure", id: "deployments/gpt-4" })
    expect(formatModel(parseModelRef("openrouter/anthropic/claude-sonnet-4#high", "x"))).toBe("openrouter/anthropic/claude-sonnet-4#high")
    // still fail closed on malformed refs
    for (const bad of ["/m", "p/", "p#x/m", "p#x/m", "p/m#high#x", "p/m#x#", "p/m #high", "p/m#high low", "no-slash", "p//m"]) {
      expect(() => parseModelRef(bad, "x")).toThrow()
    }
  })
  test("object refs reject unknown fields, '#' or '/' in providerID, '#' in id/variant", () => {
    expect(() => parseModelRef({ providerID: "p", id: "m", extra: 1 }, "x")).toThrow(/unknown model field/)
    expect(() => parseModelRef({ providerID: "p#x", id: "m" }, "x")).toThrow(/invalid providerID/)
    expect(() => parseModelRef({ providerID: "p/x", id: "m" }, "x")).toThrow(/invalid providerID/)
    expect(() => parseModelRef({ providerID: "p", id: "m#x" }, "x")).toThrow(/invalid model id/)
    expect(() => parseModelRef({ providerID: "p", id: "m", variant: "a#b" }, "x")).toThrow(/invalid variant/)
    expect(parseModelRef({ providerID: "p", id: "a/b", variant: "default" }, "x")).toEqual({ providerID: "p", id: "a/b" })
  })
  test("chains accept slashed ids end to end and dedupe across normalized variants and ref forms", () => {
    const c = normalizeOptions({ agents: { worker: ["openrouter/anthropic/claude-sonnet-4#high", "openrouter/openai/gpt-5#high"] } })
    expect(c.agents.worker.map(formatModel)).toEqual(["openrouter/anthropic/claude-sonnet-4#high", "openrouter/openai/gpt-5#high"])
    expect(() => normalizeOptions({ default: ["p/m", "p/m#default"] })).toThrow(/duplicate model/)
    expect(() => normalizeOptions({ default: ["p/m", { providerID: "p", id: "m" }] })).toThrow(/duplicate model/)
  })
  test("reserved __proto__ agent key, whitespace/blank ids and malformed error types fail closed at load", () => {
    expect(() => normalizeOptions({ agents: JSON.parse('{"__proto__": ["p/m"]}') })).toThrow(/invalid agent id/)
    expect(() => normalizeOptions({ allowAgents: ["worker "] })).toThrow(/allowAgents/)
    expect(() => normalizeOptions({ allowSessions: [""] })).toThrow(/allowSessions/)
    expect(() => normalizeOptions({ excludeAgents: ["a b"] })).toThrow(/excludeAgents/)
    expect(() => normalizeOptions({ errors: ["provider.quota "] })).toThrow(/errors/)
    expect(() => normalizeOptions({ errors: ["Provider.Quota"] })).toThrow(/invalid error type/)
    expect(() => normalizeOptions({ errors: ["provider..quota"] })).toThrow(/invalid error type/)
    expect(() => normalizeOptions({ errors: ["provider quota"] })).toThrow(/errors/)
    expect(normalizeOptions({ errors: ["provider.quota", "unknown"] }).errors.has("unknown")).toBe(true)
  })
  test("ttl/tolerance bounds reject zero, negative, NaN, Infinity and non-numbers; fractionals are allowed", () => {
    for (const bad of [0, -1, NaN, Infinity, "1000", null, true]) {
      expect(() => normalizeOptions({ ttlMs: bad as any })).toThrow(/ttlMs/)
      expect(() => normalizeOptions({ timestampToleranceMs: bad as any })).toThrow(/timestampToleranceMs/)
    }
    expect(normalizeOptions({ ttlMs: 0.5 }).ttlMs).toBe(0.5)
  })
  test("notices report a default chain without allowAgents and unknown error types; same model in several chains is fine", () => {
    const c = normalizeOptions({ default: ["p/m"], errors: ["provider.quota", "provider.quotaa"], agents: { worker: ["p/m", "q/n"], fixer: ["p/m"] } })
    expect(c.notices.join("\n")).toContain("default_chain_without_allowAgents")
    expect(c.notices.join("\n")).toContain("unknown_error_type:provider.quotaa")
    expect(normalizeOptions({ default: ["p/m"], allowAgents: ["worker"] }).notices).toEqual([])
    expect(normalizeOptions({ agents: { worker: ["p/m"] } }).notices).toEqual([])
  })
  test("allow + exclude of the same agent/session: exclusion wins", async () => {
    const bothAgents = { ...options, allowAgents: ["worker"], excludeAgents: ["worker"] }
    expect(await runSequence(makeHandler(makeCtx(), bothAgents).handler)).toBe(false)
    const bothSessions = { ...options, allowSessions: ["ses_1"], excludeSessions: ["ses_1"] }
    const { handler, logs } = makeHandler(makeCtx(), bothSessions)
    expect(await runSequence(handler)).toBe(false)
    expect(handler.status().stats.skipped.session_excluded).toBe(1)
    expect(logs.join("\n")).not.toContain("ses_1")
  })
})

describe("handler hardening", () => {
  test("execution.failed before step.failed is ignored: the step failure must land first", async () => {
    const ctx = makeCtx()
    const { handler: h } = makeHandler(ctx)
    await h.handleEvent(evBase("session.execution.started", { sessionID: "ses_1" }, "s", T0 - 100, 1))
    await h.handleEvent(evBase("session.step.started", { sessionID: "ses_1", assistantMessageID: "msg_a", agent: "worker", model: googleHelium }, "st", T0 - 50, 2))
    expect(await h.handleEvent(evBase("session.execution.failed", { sessionID: "ses_1", error: quotaError }, "ef", T0 - 5, 3))).toBe(false)
    expect(await h.handleEvent(evBase("session.step.failed", { sessionID: "ses_1", assistantMessageID: "msg_a", error: quotaError }, "sf", T0 - 10, 4))).toBe(false)
    expect(ctx.calls.filter(([n]) => n === "switchModel")).toHaveLength(0)
    expect(h.status().stats.candidates).toBe(0)
  })
  test("a retry that recovers clears the failed step; a duplicate step failure is deduped by seq", async () => {
    const ctx = makeCtx()
    const { handler: h } = makeHandler(ctx)
    await h.handleEvent(evBase("session.execution.started", { sessionID: "ses_1" }, "s", T0 - 100, 1))
    await h.handleEvent(evBase("session.step.started", { sessionID: "ses_1", assistantMessageID: "msg_a", agent: "worker", model: googleHelium }, "st", T0 - 50, 2))
    await h.handleEvent(evBase("session.step.failed", { sessionID: "ses_1", assistantMessageID: "msg_a", error: quotaError }, "sf", T0 - 10, 3))
    expect(await h.handleEvent(evBase("session.step.failed", { sessionID: "ses_1", assistantMessageID: "msg_a", error: quotaError }, "sf", T0 - 10, 3))).toBe(false)
    expect(h.status().stats.eventsStale).toBe(1)
    await h.handleEvent(evBase("session.step.started", { sessionID: "ses_1", assistantMessageID: "msg_a", agent: "worker", model: googleHelium }, "st2", T0 - 5, 4))
    expect(await h.handleEvent(evBase("session.execution.succeeded", { sessionID: "ses_1" }, "ok", T0 - 1, 5))).toBe(false)
    expect(await h.handleEvent(evBase("session.execution.failed", { sessionID: "ses_1", error: quotaError }, "ef", T0, 6))).toBe(false)
    expect(ctx.calls.filter(([n]) => n === "switchModel")).toHaveLength(0)
  })
  test("archive, move, model/agent change and interrupt during a pending switch cancel stale work", async () => {
    const invalids: [string, any][] = [
      ["session.archived", { sessionID: "ses_1" }],
      ["session.moved", { sessionID: "ses_1", location: { directory: DIR } }],
      ["session.model.selected", { sessionID: "ses_1", model: astra }],
      ["session.agent.selected", { sessionID: "ses_1", agent: "build" }],
      ["session.execution.interrupted", { sessionID: "ses_1", reason: "user" }],
    ]
    for (const [type, data] of invalids) {
      const ctx = makeCtx()
      let release!: (v: any) => void
      const gate = new Promise<any>((r) => { release = r })
      ctx.model.list = () => gate
      const { handler: h, logs } = makeHandler(ctx)
      await h.handleEvent(evBase("session.execution.started", { sessionID: "ses_1" }, "s", T0 - 100, 1))
      await h.handleEvent(evBase("session.step.started", { sessionID: "ses_1", assistantMessageID: "msg_a", agent: "worker", model: googleHelium }, "st", T0 - 50, 2))
      await h.handleEvent(evBase("session.step.failed", { sessionID: "ses_1", assistantMessageID: "msg_a", error: quotaError }, "sf", T0 - 10, 3))
      const pending = h.handleEvent(evBase("session.execution.failed", { sessionID: "ses_1", error: quotaError }, "ef", T0, 4))
      await Promise.resolve()
      await h.handleEvent(evBase(type, data, "inv", T0 + 1, 5))
      release({ data: [{ providerID: "zai-coding-plan", id: "glm-5.4", enabled: true, capabilities: { tools: true }, variants: [{ id: "high" }] }] })
      expect(await pending).toBe(false)
      expect(ctx.calls.filter(([n]) => n === "switchModel")).toHaveLength(0)
      expect(logs.join("\n")).toContain("reason=attempt_cancelled")
      expect(h.status().stats.skipped.attempt_cancelled).toBe(1)
    }
  })
  test("mixed error scopes never fall through to the failing provider (step quota + execution no-route)", async () => {
    const ctx = makeCtx()
    const { handler: h } = makeHandler(ctx, { ...options, agents: { worker: [googleHelium, googleNeon, zai] } })
    expect(await runSequence(h, { stepError: quotaError, failedError: noRouteError })).toBe(true)
    expect(ctx.sessionState.model).toEqual(zai)
    // both model-scoped: same provider is allowed
    const ctx2 = makeCtx()
    const { handler: h2 } = makeHandler(ctx2, { ...options, agents: { worker: [googleHelium, googleNeon, zai] } })
    expect(await runSequence(h2, { stepError: noRouteError, failedError: unsupportedError })).toBe(true)
    expect(ctx2.sessionState.model).toEqual(googleNeon)
  })
  test("session read errors are logged and counted instead of rejecting the handler", async () => {
    const ctx = makeCtx()
    ctx.session.get = async () => { throw new Error("boom ses_1 secret") }
    const { handler: h, logs } = makeHandler(ctx)
    expect(await runSequence(h)).toBe(false)
    expect(logs.join("\n")).toContain("reason=session_read_error")
    expect(logs.join("\n")).not.toContain("secret")
    expect(logs.join("\n")).not.toContain("ses_1")
    expect(h.status().stats.skipped.session_read_error).toBe(1)
    expect(ctx.calls.filter(([n]) => n === "switchModel")).toHaveLength(0)
  })
  test("skips are counted by reason: ttl, target unavailable, mismatch, no target, no chain, agent excluded", async () => {
    const cases: [any, string][] = [
      [{ ...options, now: () => T0 + 900_000, ttlMs: 60_000 }, "ttl_expired"],
      [{ ...options, agents: { worker: [googleHelium, zai] }, modelList: { data: [] } }, "target_unavailable"],
      [{ ...options, sessionPatch: { outcome: "succeeded" } }, "session_mismatch"],
      [{ ...options, agents: { worker: [zai] } }, "no_target"],
      [{ ...options, agents: { worker: [] }, allowAgents: ["worker"] }, "no_chain"],
      [{ ...options, excludeAgents: ["worker"] }, "agent_excluded"],
      [{ ...options, allowSessions: ["other"] }, "session_not_allowed"],
      [{ ...options, allowAgents: ["fixer"], agents: {} }, "agent_not_allowed"],
    ]
    for (const [opts, reason] of cases) {
      const { modelList, sessionPatch, ...handlerOptions } = opts
      const ctx = makeCtx(sessionPatch)
      if (modelList) ctx.model.list = async () => modelList as any
      const { handler: h, logs } = makeHandler(ctx, handlerOptions)
      expect(await runSequence(h)).toBe(false)
      expect(h.status().stats.skipped[reason]).toBe(1)
      expect(h.status().stats.candidates).toBe(1)
      expect(ctx.calls.filter(([n]) => n === "switchModel")).toHaveLength(0)
      expect(logs.join("\n")).not.toContain("ses_1")
    }
  })
  test("stale executions are swept once the tracking bound is reached", async () => {
    const ctx = makeCtx()
    const h = createFailoverHandler(ctx, { ...options, ttlMs: 1000, now: () => T0, log: () => {} })
    for (let i = 0; i < 2000; i++) await h.handleEvent(evBase("session.execution.started", { sessionID: `ses_${i}` }, `s_${i}`, T0 - 5000, i + 1))
    expect(h.status().stats.trackedExecutions).toBe(2000)
    // Bound reached: executions older than the TTL are dropped; fresh ones are kept.
    await h.handleEvent(evBase("session.execution.started", { sessionID: "ses_fresh" }, "s_fresh", T0, 5000))
    expect(h.status().stats.trackedExecutions).toBe(1)
    expect(h.status().stats.eventsSeen).toBe(2001)
  })
  test("after dispose no in-flight attempt can write", async () => {
    const ctx = makeCtx()
    let release!: (v: any) => void
    const gate = new Promise<any>((r) => { release = r })
    ctx.model.list = () => gate
    const { handler: h } = makeHandler(ctx)
    await h.handleEvent(evBase("session.execution.started", { sessionID: "ses_1" }, "s", T0 - 100, 1))
    await h.handleEvent(evBase("session.step.started", { sessionID: "ses_1", assistantMessageID: "msg_a", agent: "worker", model: googleHelium }, "st", T0 - 50, 2))
    await h.handleEvent(evBase("session.step.failed", { sessionID: "ses_1", assistantMessageID: "msg_a", error: quotaError }, "sf", T0 - 10, 3))
    const pending = h.handleEvent(evBase("session.execution.failed", { sessionID: "ses_1", error: quotaError }, "ef", T0, 4))
    await Promise.resolve()
    h.cancelAll()
    release({ data: [{ providerID: "zai-coding-plan", id: "glm-5.4", enabled: true, capabilities: { tools: true }, variants: [{ id: "high" }] }] })
    expect(await pending).toBe(false)
    expect(ctx.calls.filter(([n]) => n === "switchModel")).toHaveLength(0)
  })
})

describe("stream health", () => {
  test("a stream that ends or errors is resubscribed with backoff; replayed events never switch twice; dispose stops it", async () => {
    let subscriptions = 0
    const ctx: any = makeCtx()
    ctx.event.subscribe = () => {
      subscriptions++
      const replay = subscriptions <= 2
      return (async function* () {
        if (!replay) return
        yield evBase("session.execution.started", { sessionID: "ses_1" }, "s", T0 - 100, 1)
        yield evBase("session.step.started", { sessionID: "ses_1", assistantMessageID: "msg_a", agent: "worker", model: googleHelium }, "st", T0 - 50, 2)
        yield evBase("session.step.failed", { sessionID: "ses_1", assistantMessageID: "msg_a", error: quotaError }, "sf", T0 - 10, 3)
        yield evBase("session.execution.failed", { sessionID: "ses_1", error: quotaError }, "ef", T0, 4)
      })()
    }
    const logs: string[] = []
    const handle = attachFailover(ctx, { ...options, now: () => T0, log: (m: string) => logs.push(m) })
    await new Promise((r) => setTimeout(r, 30))
    expect(ctx.calls.filter(([n]) => n === "switchModel")).toHaveLength(1)
    expect(handle.status().stats.streamRestarts).toBe(1)
    expect(logs.join("\n")).toContain("reason=stream_ended")
    await new Promise((r) => setTimeout(r, 1100))
    expect(subscriptions).toBe(2)
    // replay after the restart is deduplicated by durable.seq: still exactly one switch
    expect(ctx.calls.filter(([n]) => n === "switchModel")).toHaveLength(1)
    expect(handle.status().stats.eventsStale).toBe(4)
    handle.dispose()
    await new Promise((r) => setTimeout(r, 1100))
    expect(subscriptions).toBe(2)
    expect(handle.status().stats.streamRestarts).toBe(2)
  }, 10_000)
  test("a subscribe that throws is retried after backoff and counted; unexpected handler errors are logged", async () => {
    let subscriptions = 0
    const ctx: any = makeCtx()
    ctx.event.subscribe = () => {
      subscriptions++
      if (subscriptions === 1) throw new Error("boom")
      return (async function* () {})()
    }
    const logs: string[] = []
    let clockReads = 0
    const flakyClock = () => { if (clockReads++ > 0) throw new Error("clock"); return T0 }
    const handle = attachFailover(ctx, { ...options, log: (m: string) => logs.push(m), now: flakyClock })
    await new Promise((r) => setTimeout(r, 30))
    expect(logs.join("\n")).toContain("reason=stream_error")
    expect(handle.status().stats.streamRestarts).toBe(1)
    handle.dispose()
    const ctx2: any = makeCtx()
    ctx2.event.subscribe = () => (async function* () { yield evBase("session.execution.started", { sessionID: "ses_1" }, "s", T0, 1) })()
    const logs2: string[] = []
    let clockReads2 = 0
    const handle2 = attachFailover(ctx2, { ...options, log: (m: string) => logs2.push(m), now: () => { if (clockReads2++ > 0) throw new Error("clock"); return T0 } })
    await new Promise((r) => setTimeout(r, 30))
    expect(logs2.join("\n")).toContain("reason=handler_error")
    expect(handle2.status().stats.handlerErrors).toBe(1)
    handle2.dispose()
  })
})
