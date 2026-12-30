import { describe, expect, test } from "bun:test"
import { attachFailover, createFailoverHandler, formatStatus, registerStatusTool, STATUS_TOOL_NAME, type FailoverStatus } from "./logic.ts"

const DIR = "/home/demo/project"
const googleHelium = { providerID: "google-ai-plan", id: "gemini-helium", variant: "high" }
const zai = { providerID: "zai-coding-plan", id: "glm-5.4", variant: "high" }
const T0 = 1_760_000_000_000
const quotaError = { type: "provider.quota", status: 402, message: "quota", response: { body: '{"secret":"body"}' } }

const evBase = (type: string, data: any, id: string, created = T0, seq?: number) => ({
  id,
  created,
  type,
  location: { directory: DIR },
  durable: seq === undefined ? undefined : { aggregateID: "ses_1", seq },
  data,
})

const options = { agents: { worker: [googleHelium, zai] }, default: [googleHelium, zai], allowAgents: ["worker"], excludeAgents: ["build"], excludeSessions: ["ses_main"], errors: ["provider.quota", "provider.auth"], ttlMs: 60000, timestampToleranceMs: 1000 }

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
  const added: any[] = []
  const ctx: any = {
    location: { directory: DIR },
    options: {},
    session: {
      async get(input: any) { calls.push(["get", input]); return { ...session } },
      async switchModel(input: any) { calls.push(["switchModel", input]); session.model = input.model },
    },
    model: {
      async list() {
        return { data: [
          { providerID: "google-ai-plan", id: "gemini-helium", enabled: true, capabilities: { tools: true }, variants: [{ id: "high" }] },
          { providerID: "zai-coding-plan", id: "glm-5.4", enabled: true, capabilities: { tools: true }, variants: [{ id: "high" }] },
        ] }
      },
    },
    event: { subscribe() { return (async function* () {})() } },
    tool: {
      async transform(callback: (editor: any) => void) {
        callback({ add: (tool: any) => added.push(tool) })
        return { dispose: async () => { ctx.toolDisposed = true } }
      },
      async list() { return added },
    },
    calls,
    added,
    sessionState: session,
  }
  return ctx
}

async function runSequence(handler: any, model = googleHelium, seqBase = 1) {
  await handler.handleEvent(evBase("session.execution.started", { sessionID: "ses_1" }, "s", T0 - 100, seqBase))
  await handler.handleEvent(evBase("session.step.started", { sessionID: "ses_1", assistantMessageID: "msg_a", agent: "worker", model }, "st", T0 - 50, seqBase + 1))
  await handler.handleEvent(evBase("session.step.failed", { sessionID: "ses_1", assistantMessageID: "msg_a", error: quotaError }, "sf", T0 - 10, seqBase + 2))
  return handler.handleEvent(evBase("session.execution.failed", { sessionID: "ses_1", error: quotaError }, "ef", T0, seqBase + 3))
}

describe("status tool", () => {
  test("registers model_failover_status, verifies it through ctx.tool.list and renders text/json without ids or bodies", async () => {
    const ctx = makeCtx()
    const logs: string[] = []
    const handler = createFailoverHandler(ctx, { ...options, log: (m: string) => logs.push(m), now: () => T0 })
    expect(await runSequence(handler)).toBe(true)
    expect(await registerStatusTool(ctx, handler)).toBe("listed")
    expect(ctx.added).toHaveLength(1)
    const tool = ctx.added[0]
    expect(tool.name).toBe(STATUS_TOOL_NAME)
    expect(tool.options).toEqual({ codemode: true })
    expect(tool.input.additionalProperties).toBe(false)
    expect(logs.join("\n")).toContain(`status tool registered name=${STATUS_TOOL_NAME} listed=true`)

    const text: string = (await tool.execute({})).content
    expect(text).toContain("model-failover status dryRun=false location=/home/demo/project")
    expect(text).toContain("errors: provider.quota, provider.auth")
    expect(text).toContain("  default: google-ai-plan/gemini-helium#high -> zai-coding-plan/glm-5.4#high")
    expect(text).toContain("  worker: google-ai-plan/gemini-helium#high -> zai-coding-plan/glm-5.4#high")
    expect(text).toContain("allowAgents=worker allowSessions=(unset) excludeAgents=build excludeSessions=1")
    expect(text).toContain("bounds: ttlMs=60000 timestampToleranceMs=1000")
    expect(text).toContain("events=4 stale=0 candidates=1 switches=1 verified=0 dryRun=0 writeFailures=0 handlerErrors=0 streamRestarts=0 tracked=0")
    expect(text).toContain("skipped: none")
    expect(text).toContain("statusTool=registered")
    for (const secret of ["ses_1", "msg_a", "secret", "ses_main", "body"]) expect(text).not.toContain(secret)

    const json: FailoverStatus = JSON.parse((await tool.execute({ format: "json" })).content)
    expect(json.dryRun).toBe(false)
    expect(json.errors).toEqual(["provider.quota", "provider.auth"])
    expect(json.chains.worker).toEqual([googleHelium, zai])
    expect(json.allowSessions).toBeUndefined()
    expect(json.excludeSessions).toBe(1)
    expect(json.stats.switches).toBe(1)
    expect(json.stats.lastSwitchAt).toBe(T0)
    expect(json.statusTool).toBe(true)
    expect(JSON.stringify(json)).not.toContain("ses_")
  })

  test("counters: skipped by reason, dry-run intents, verified and failed writes", async () => {
    const ctx = makeCtx()
    const handler = createFailoverHandler(ctx, { ...options, excludeSessions: ["ses_other"], log: () => {}, now: () => T0 })
    await runSequence(handler)
    expect(handler.status().stats.switches).toBe(1)
    // last in chain: no target
    ctx.sessionState.model = zai
    await runSequence(handler, zai, 10)
    expect(handler.status().stats.skipped.no_target).toBe(1)
    // dry run
    const dry = createFailoverHandler(makeCtx(), { ...options, dryRun: true, log: () => {}, now: () => T0 })
    await runSequence(dry)
    expect(dry.status().stats.dryRunIntents).toBe(1)
    expect(dry.status().stats.switches).toBe(0)
    // write fails but lands: verified; write fails and does not land: failure
    const verified = makeCtx()
    verified.session.switchModel = async (input: any) => { verified.sessionState.model = input.model; throw new Error("x") }
    const hv = createFailoverHandler(verified, { ...options, log: () => {}, now: () => T0 })
    await runSequence(hv)
    const failed = makeCtx()
    failed.session.switchModel = async () => { throw new Error("x") }
    const hf = createFailoverHandler(failed, { ...options, log: () => {}, now: () => T0 })
    await runSequence(hf)
    expect(hv.status().stats.switchesVerified).toBe(1)
    expect(hv.status().stats.writeFailures).toBe(1)
    expect(hf.status().stats.writeFailures).toBe(1)
    expect(hf.status().stats.switches).toBe(0)
    const text = formatStatus(hf.status())
    expect(text).toContain("writeFailures=1")
    expect(text).toContain("skipped: none")
  })

  test("unavailable without the tool registry; reports a transform error without breaking failover", async () => {
    const ctx = makeCtx()
    delete ctx.tool
    const logs: string[] = []
    const handler = createFailoverHandler(ctx, { ...options, log: (m: string) => logs.push(m), now: () => T0 })
    expect(await registerStatusTool(ctx, handler)).toBe("unavailable")
    expect(handler.status().statusTool).toBe(false)
    expect(logs.join("\n")).toContain("status tool unavailable name=model_failover_status reason=no_tool_registry")
    expect(formatStatus(handler.status())).toContain("statusTool=unavailable")
    const broken = makeCtx()
    broken.tool.transform = async () => { throw new Error("nope") }
    const logsBroken: string[] = []
    const h2 = createFailoverHandler(broken, { ...options, log: (m: string) => logsBroken.push(m), now: () => T0 })
    expect(await registerStatusTool(broken, h2)).toBe("error")
    expect(logsBroken.join("\n")).toContain("status tool unavailable name=model_failover_status reason=tool_register_error")
    expect(await runSequence(h2)).toBe(true)
  })

  test("attachFailover registers the tool in the background and dispose unregisters it", async () => {
    const ctx = makeCtx()
    const handle = attachFailover(ctx, { ...options, now: () => T0, log: () => {} })
    await new Promise((r) => setTimeout(r, 20))
    expect(handle.status().statusTool).toBe(true)
    expect(ctx.added.map((t) => t.name)).toEqual([STATUS_TOOL_NAME])
    handle.dispose()
    await new Promise((r) => setTimeout(r, 10))
    expect(ctx.toolDisposed).toBe(true)
    expect(handle.status().statusTool).toBe(false)
    // legacy call form still works
    const handle2 = attachFailover(makeCtx(), { ...options, now: () => T0, log: () => {} })
    handle2()
  })
})
