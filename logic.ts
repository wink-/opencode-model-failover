export type ModelRef = {
  providerID: string
  id: string
  variant?: string
}

export const STRONG_ERROR_TYPES = [
  "provider.quota",
  "provider.go-active",
  "provider.go-access",
  "provider.go-limit",
  "provider.free-limit",
  "provider.budget-limit",
  "provider.model-budget-limit",
  "provider.chatgpt-limit",
  "provider.chatgpt-workspace-limit",
  "provider.auth",
  "provider.no-route",
  "provider.unsupported-operation",
] as const

/** Errors where another model on the same provider may help (model/route-specific), unlike quota/auth. */
export const MODEL_SCOPED_ERROR_TYPES = new Set(["provider.no-route", "provider.unsupported-operation"])

type RawModel = string | ModelRef
export type RawChain = RawModel[]

export type FailoverOptions = {
  dryRun?: boolean
  default?: RawChain
  agents?: Record<string, RawChain>
  allowAgents?: string[]
  allowSessions?: string[]
  excludeSessions?: string[]
  excludeAgents?: string[]
  errors?: string[]
  ttlMs?: number
  timestampToleranceMs?: number
  log?: (message: string) => void
  now?: () => number
}

export type NormalizedConfig = {
  dryRun: boolean
  defaultChain: ModelRef[]
  agents: Record<string, ModelRef[]>
  allowAgents: Set<string> | undefined
  allowSessions: Set<string> | undefined
  excludeSessions: Set<string>
  excludeAgents: Set<string>
  errors: Set<string>
  ttlMs: number
  timestampToleranceMs: number
}

function normVariant(variant: string | undefined): string | undefined {
  if (variant === undefined) return undefined
  const v = variant.trim()
  if (!v || v === "default") return undefined
  return v
}

export function formatModel(model: ModelRef | undefined): string {
  if (!model) return "(none)"
  const v = normVariant(model.variant)
  return `${model.providerID}/${model.id}${v ? `#${v}` : ""}`
}

export function sameModel(a: ModelRef | undefined, b: ModelRef | undefined): boolean {
  if (!a || !b) return false
  return a.providerID === b.providerID && a.id === b.id && normVariant(a.variant) === normVariant(b.variant)
}

export function parseModelRef(raw: unknown, where: string): ModelRef {
  if (typeof raw === "string") {
    const trimmed = raw.trim()
    const slash = trimmed.indexOf("/")
    if (slash <= 0 || slash !== trimmed.lastIndexOf("/")) throw new Error(`${where}: invalid model reference ${JSON.stringify(raw)}; expected provider/model[#variant]`)
    const providerID = trimmed.slice(0, slash)
    let rest = trimmed.slice(slash + 1)
    if (!providerID || /\s/.test(providerID)) throw new Error(`${where}: invalid model reference ${JSON.stringify(raw)}`)
    let variant: string | undefined
    const hash = rest.lastIndexOf("#")
    if (hash >= 0) {
      variant = rest.slice(hash + 1)
      rest = rest.slice(0, hash)
      if (!variant || /\s/.test(variant)) throw new Error(`${where}: invalid variant in ${JSON.stringify(raw)}`)
    }
    const id = rest
    if (!id || /\s/.test(id) || id.includes("#")) throw new Error(`${where}: invalid model reference ${JSON.stringify(raw)}`)
    const out: ModelRef = { providerID, id }
    const nv = normVariant(variant)
    if (nv) out.variant = nv
    return out
  }
  if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>
    const providerID = obj.providerID
    const id = obj.id
    const variant = obj.variant
    if (typeof providerID !== "string" || !providerID || /\s/.test(providerID) || providerID.includes("/")) throw new Error(`${where}: invalid providerID`)
    if (typeof id !== "string" || !id || /\s/.test(id) || id.includes("#")) throw new Error(`${where}: invalid model id`)
    if (variant !== undefined && (typeof variant !== "string" || !variant || /\s/.test(variant))) throw new Error(`${where}: invalid variant`)
    const out: ModelRef = { providerID, id }
    const nv = normVariant(variant)
    if (nv) out.variant = nv
    return out
  }
  throw new Error(`${where}: expected a model string or {providerID,id,variant?}`)
}

function parseChain(raw: unknown, where: string): ModelRef[] {
  if (!Array.isArray(raw)) throw new Error(`${where}: expected an array of models`)
  const seen = new Set<string>()
  const chain: ModelRef[] = []
  for (let i = 0; i < raw.length; i++) {
    const model = parseModelRef(raw[i], `${where}[${i}]`)
    const key = formatModel(model)
    if (seen.has(key)) throw new Error(`${where}[${i}]: duplicate model ${key}`)
    seen.add(key)
    chain.push(model)
  }
  return chain
}

export function normalizeOptions(raw: unknown): NormalizedConfig {
  const options = raw === undefined || raw === null ? {} : raw
  if (typeof options !== "object" || Array.isArray(options)) throw new Error("options must be an object")
  const opts = options as Record<string, unknown>
  const allowed = new Set(["dryRun", "default", "agents", "allowAgents", "allowSessions", "excludeSessions", "excludeAgents", "errors", "ttlMs", "timestampToleranceMs", "log", "now"])
  for (const key of Object.keys(opts)) if (!allowed.has(key)) throw new Error(`unknown option ${JSON.stringify(key)}`)
  if (opts.dryRun !== undefined && typeof opts.dryRun !== "boolean") throw new Error("dryRun must be a boolean")
  const defaultChain = opts.default === undefined ? [] : parseChain(opts.default, "default")
  const agents: Record<string, ModelRef[]> = {}
  if (opts.agents !== undefined) {
    if (!opts.agents || typeof opts.agents !== "object" || Array.isArray(opts.agents)) throw new Error("agents must be an object")
    for (const [agent, chain] of Object.entries(opts.agents as Record<string, unknown>)) {
      if (!agent || /\s/.test(agent)) throw new Error(`invalid agent id ${JSON.stringify(agent)}`)
      agents[agent] = parseChain(chain, `agents.${agent}`)
    }
  }
  const parseIds = (value: unknown, name: string): Set<string> | undefined => {
    if (value === undefined) return undefined
    if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || !item)) throw new Error(`${name} must be an array of strings`)
    return new Set(value as string[])
  }
  const errors = parseIds(opts.errors, "errors") ?? new Set<string>(STRONG_ERROR_TYPES)
  if (errors.size === 0) throw new Error("errors must not be empty (disable the plugin with an empty chain instead)")
  const numberOption = (value: unknown, name: string, fallback: number): number => {
    if (value === undefined) return fallback
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive number`)
    return value
  }
  return {
    dryRun: opts.dryRun === true,
    defaultChain,
    agents,
    allowAgents: parseIds(opts.allowAgents, "allowAgents"),
    allowSessions: parseIds(opts.allowSessions, "allowSessions"),
    excludeSessions: parseIds(opts.excludeSessions, "excludeSessions") ?? new Set<string>(),
    excludeAgents: parseIds(opts.excludeAgents, "excludeAgents") ?? new Set<string>(),
    errors,
    ttlMs: numberOption(opts.ttlMs, "ttlMs", 15 * 60_000),
    timestampToleranceMs: numberOption(opts.timestampToleranceMs, "timestampToleranceMs", 5_000),
  }
}

export function isFailoverError(error: unknown, errors: ReadonlySet<string>): boolean {
  if (!error || typeof error !== "object") return false
  const type = (error as { type?: unknown }).type
  return typeof type === "string" && errors.has(type)
}

export function chainFor(agent: string | undefined, config: NormalizedConfig): readonly ModelRef[] {
  if (agent && Object.prototype.hasOwnProperty.call(config.agents, agent)) return config.agents[agent]
  if (config.allowAgents && (!agent || !config.allowAgents.has(agent))) return []
  return config.defaultChain
}

/**
 * Choose the next fallback in an ordered chain.
 * The current provider/model/variant must appear in the chain and must not be last (no wrap-around).
 * Provider-scoped failures (quota/auth/etc.) skip remaining entries from the same provider; model/route-scoped
 * failures may move to another model on the same provider.
 */
export function nextFallback(current: ModelRef | undefined, chain: readonly ModelRef[], errorType = "provider.quota"): ModelRef | undefined {
  if (!current) return undefined
  const index = chain.findIndex((candidate) => sameModel(candidate, current))
  if (index < 0 || index === chain.length - 1) return undefined
  for (let i = index + 1; i < chain.length; i++) {
    if (sameModel(chain[i], current)) continue
    if (!MODEL_SCOPED_ERROR_TYPES.has(errorType) && chain[i].providerID === current.providerID) continue
    return chain[i]
  }
  return undefined
}

type ModelInfoLike = {
  providerID?: string
  id?: string
  modelID?: string
  enabled?: boolean
  capabilities?: { tools?: boolean }
  variants?: unknown
}

function variantIds(variants: unknown): string[] {
  if (Array.isArray(variants)) {
    return variants.map((entry) => (typeof entry === "string" ? entry : entry && typeof entry === "object" ? (entry as { id?: unknown }).id : undefined)).filter((id): id is string => typeof id === "string")
  }
  if (variants && typeof variants === "object") return Object.keys(variants as Record<string, unknown>)
  return []
}

type SessionLike = {
  id?: string
  agent?: string
  model?: ModelRef
  outcome?: string
  location?: { directory?: string }
  time?: { created?: number; updated?: number; busy?: number; idle?: number; archived?: number }
}

type LocationLike = { directory?: string; workspaceID?: string }

type PluginContextLike = {
  location?: LocationLike
  session: {
    get(input: { sessionID: string }): Promise<SessionLike>
    switchModel(input: { sessionID: string; model: ModelRef }): Promise<void>
  }
  model?: {
    list(input?: { types?: string[] }): Promise<{ data?: ModelInfoLike[] } | ModelInfoLike[] | null | undefined>
  }
  event: {
    subscribe(options: { types: string[]; signal: AbortSignal }): AsyncIterable<FailoverEvent>
  }
  options?: unknown
}

export type FailoverEvent = {
  id?: string
  created?: number
  type: string
  location?: LocationLike
  durable?: { aggregateID?: string; seq?: number; version?: unknown }
  data?: { sessionID?: string; error?: unknown; assistantMessageID?: string; agent?: string; model?: ModelRef } & Record<string, unknown>
}

type StepInfo = { assistantMessageID: string; agent: string; model: ModelRef; startedAt: number; startedId?: string }
type FailedStep = { assistantMessageID: string; error: unknown; failedAt: number; failedId?: string }
type ExecutionInfo = { token: number; startKey: string; startedAt: number; startedId?: string; step?: StepInfo; failedStep?: FailedStep }
type Attempt = { token: number; cancelled: boolean }

function normDir(dir: string): string {
  return dir.replace(/\\/g, "/").replace(/\/+$/, "").replace(/\/+/g, "/").toLowerCase()
}

function ownsLocation(ctx: PluginContextLike, event: FailoverEvent): boolean {
  const ctxLoc = ctx.location
  const evLoc = event.location
  if (!ctxLoc || !evLoc || typeof ctxLoc.directory !== "string" || typeof evLoc.directory !== "string") return false
  if (normDir(ctxLoc.directory) !== normDir(evLoc.directory)) return false
  if (ctxLoc.workspaceID !== undefined || evLoc.workspaceID !== undefined) {
    if (ctxLoc.workspaceID !== evLoc.workspaceID) return false
  }
  return true
}

const INVALIDATE = new Set([
  "session.execution.succeeded",
  "session.execution.interrupted",
  "session.model.selected",
  "session.agent.selected",
  "session.archived",
  "session.moved",
  "session.inbox.delivered",
  "session.inbox.enqueued",
  "session.inbox.cancelled",
])

const SUBSCRIBED_EVENTS = [
  "session.execution.started",
  "session.step.started",
  "session.step.failed",
  "session.execution.failed",
  "session.execution.succeeded",
  "session.execution.interrupted",
  "session.model.selected",
  "session.agent.selected",
  "session.archived",
  "session.moved",
  "session.inbox.delivered",
  "session.inbox.enqueued",
  "session.inbox.cancelled",
]

export function createFailoverHandler(ctx: PluginContextLike, rawOptions: FailoverOptions | unknown = {}) {
  const options = rawOptions as FailoverOptions
  const config = normalizeOptions(options)
  const log = options.log ?? ((message: string) => console.error(message))
  const now = options.now ?? (() => Date.now())
  const executions = new Map<string, ExecutionInfo>()
  const attempts = new Map<string, Attempt>()
  const processed = new Set<string>()
  const lastSeq = new Map<string, number>()
  let nextToken = 0
  let disposed = false

  function trimSet<T>(set: Set<T>, max: number) {
    if (set.size <= max) return
    const oldest = set.values().next().value
    if (oldest !== undefined) set.delete(oldest)
  }

  function cancelAttempt(sid: string) {
    const a = attempts.get(sid)
    if (a) {
      a.cancelled = true
      attempts.delete(sid)
    }
  }

  async function modelAvailable(model: ModelRef): Promise<boolean> {
    if (!ctx.model || typeof ctx.model.list !== "function") return true
    try {
      const result = await ctx.model.list({ types: ["chat"] })
      const models = Array.isArray(result) ? result : result?.data
      if (!Array.isArray(models)) {
        log("[model-failover] skipped reason=model_list_malformed")
        return false
      }
      const found = models.find((item) => item && item.providerID === model.providerID && (item.id === model.id || item.modelID === model.id))
      if (!found || found.enabled !== true || found.capabilities?.tools !== true) return false
      if (model.variant) {
        const ids = variantIds(found.variants)
        if (!ids.includes(model.variant)) return false
      }
      return true
    } catch {
      log("[model-failover] skipped reason=model_list_error")
      return false
    }
  }

  function sessionMatches(session: SessionLike, step: StepInfo, current: ModelRef, eventAt: number, startedAt: number, failedAt: number): boolean {
    if (!session || session.agent !== step.agent) return false
    if (!session.model || !sameModel(session.model, current)) return false
    if (!session.location?.directory || !ctx.location?.directory || normDir(session.location.directory) !== normDir(ctx.location.directory)) return false
    if (session.outcome !== "failed") return false
    const time = session.time
    if (!time || typeof time.idle !== "number" || typeof time.busy !== "number") return false
    if (time.archived !== undefined) return false
    if (Math.abs(time.idle - eventAt) > config.timestampToleranceMs) return false
    if (time.idle < startedAt - config.timestampToleranceMs) return false
    if (time.busy > failedAt + config.timestampToleranceMs) return false
    if (time.busy > time.idle) return false
    if (failedAt < startedAt - config.timestampToleranceMs) return false
    return true
  }

  async function handleEvent(event: FailoverEvent): Promise<boolean> {
    if (disposed) return false
    if (!ownsLocation(ctx, event)) return false
    const sid = event.data?.sessionID
    if (!sid || typeof sid !== "string") return false
    const seq = event.durable?.seq
    if (typeof seq === "number") {
      const last = lastSeq.get(sid)
      if (last !== undefined && seq <= last) return false
      lastSeq.set(sid, seq)
      trimSet(lastSeq, 2000)
    }
    const wall = now()
    const eventAt = typeof event.created === "number" ? event.created : wall

    if (event.type === "session.execution.started") {
      cancelAttempt(sid)
      executions.set(sid, { token: ++nextToken, startKey: typeof seq === "number" ? String(seq) : event.id ?? String(eventAt), startedAt: eventAt, startedId: event.id })
      return false
    }
    if (event.type === "session.execution.succeeded" || event.type === "session.execution.interrupted") {
      executions.delete(sid)
      cancelAttempt(sid)
      return false
    }
    if (INVALIDATE.has(event.type)) {
      cancelAttempt(sid)
      const current = executions.get(sid)
      if (current) {
        current.failedStep = undefined
        if (event.type === "session.model.selected" || event.type === "session.agent.selected" || event.type === "session.archived" || event.type === "session.moved") current.step = undefined
      }
      return false
    }
    if (event.type === "session.step.started") {
      const current = executions.get(sid)
      if (!current) return false
      const data = event.data
      if (!data || typeof data.assistantMessageID !== "string" || typeof data.agent !== "string" || !data.model) {
        current.step = undefined
        current.failedStep = undefined
        return false
      }
      current.step = { assistantMessageID: data.assistantMessageID, agent: data.agent, model: data.model, startedAt: eventAt, startedId: event.id }
      current.failedStep = undefined
      return false
    }
    if (event.type === "session.step.failed") {
      const current = executions.get(sid)
      if (!current || !current.step) return false
      const data = event.data
      if (!data || data.assistantMessageID !== current.step.assistantMessageID) return false
      if (isFailoverError(data.error, config.errors)) current.failedStep = { assistantMessageID: current.step.assistantMessageID, error: data.error, failedAt: eventAt, failedId: event.id }
      else current.failedStep = undefined
      return false
    }
    if (event.type !== "session.execution.failed") return false

    const current = executions.get(sid)
    executions.delete(sid)
    if (!current || !current.step || !current.failedStep) return false
    if (!isFailoverError(event.data?.error, config.errors) || !isFailoverError(current.failedStep.error, config.errors)) return false
    const dedupeKey = `${sid}:${current.startKey}`
    if (processed.has(dedupeKey)) return false
    processed.add(dedupeKey)
    trimSet(processed, 2000)
    if (attempts.has(sid)) return false
    if (config.excludeSessions.has(sid)) return false
    if (config.allowSessions && !config.allowSessions.has(sid)) return false
    const token = current.token
    const step = current.step
    const failed = current.failedStep
    if (wall - current.startedAt > config.ttlMs || wall - failed.failedAt > config.ttlMs) {
      log("[model-failover] skipped reason=ttl_expired")
      return false
    }
    const agent = step.agent
    if (config.excludeAgents.has(agent)) return false
    if (config.allowAgents && !config.allowAgents.has(agent)) return false
    const currentModel = step.model
    const chain = chainFor(agent, config)
    if (chain.length === 0) return false
    const errorType = (event.data?.error as { type?: unknown }).type
    const target = nextFallback(currentModel, chain, typeof errorType === "string" ? errorType : "")
    if (!target) return false
    const attempt: Attempt = { token, cancelled: false }
    attempts.set(sid, attempt)
    try {
      if (!(await modelAvailable(target))) {
        log("[model-failover] skipped reason=target_unavailable")
        return false
      }
      if (attempt.cancelled || attempts.get(sid) !== attempt || disposed) {
        log("[model-failover] skipped reason=attempt_cancelled")
        return false
      }
      const session = await ctx.session.get({ sessionID: sid })
      if (!sessionMatches(session, step, currentModel, eventAt, current.startedAt, failed.failedAt)) {
        log("[model-failover] skipped reason=session_mismatch")
        return false
      }
      if (attempt.cancelled || attempts.get(sid) !== attempt || disposed) {
        log("[model-failover] skipped reason=attempt_cancelled")
        return false
      }
      const fresh = await ctx.session.get({ sessionID: sid })
      if (
        !fresh ||
        fresh.agent !== session.agent ||
        !fresh.model ||
        !sameModel(fresh.model, currentModel) ||
        fresh.outcome !== session.outcome ||
        fresh.time?.idle !== session.time?.idle ||
        fresh.time?.busy !== session.time?.busy ||
        fresh.time?.archived !== session.time?.archived
      ) {
        log("[model-failover] skipped reason=session_changed")
        return false
      }
      if (attempt.cancelled || attempts.get(sid) !== attempt || disposed) {
        log("[model-failover] skipped reason=attempt_cancelled")
        return false
      }
      const err = event.data?.error as { type?: unknown; status?: unknown }
      const reason = `${typeof err?.type === "string" ? err.type : "error"}${typeof err?.status === "number" ? `_${err.status}` : ""}`
      if (config.dryRun) {
        log(`[model-failover] dryRun agent=${agent} would switch ${formatModel(currentModel)} -> ${formatModel(target)} reason=${reason}`)
        return true
      }
      try {
        await ctx.session.switchModel({ sessionID: sid, model: target })
      } catch {
        // Verify once on write failure/uncertainty; never retry.
        try {
          const check = await ctx.session.get({ sessionID: sid })
          if (check?.model && sameModel(check.model, target)) {
            log(`[model-failover] switched agent=${agent} ${formatModel(currentModel)} -> ${formatModel(target)} reason=${reason}_write_uncertain_verified`)
            return true
          }
        } catch {}
        log("[model-failover] switch failed reason=provider_error")
        return false
      }
      log(`[model-failover] switched agent=${agent} ${formatModel(currentModel)} -> ${formatModel(target)} reason=${reason}`)
      return true
    } finally {
      if (attempts.get(sid) === attempt) attempts.delete(sid)
    }
  }

  function cancelAll() {
    for (const a of attempts.values()) a.cancelled = true
    attempts.clear()
  }

  return { handleEvent, config, log, cancelAll, cancelAttempt }
}

export function attachFailover(ctx: PluginContextLike, rawOptions: FailoverOptions | unknown = {}): () => void {
  const options = rawOptions as FailoverOptions
  const handler = createFailoverHandler(ctx, options)
  const controller = new AbortController()
  void (async () => {
    try {
      const events = ctx.event.subscribe({ types: SUBSCRIBED_EVENTS, signal: controller.signal })
      for await (const event of events) {
        // Do not await handler work: state updates and invalidation events must keep flowing while a switch is pending.
        void handler.handleEvent(event).catch(() => {})
      }
    } catch {
      if (!controller.signal.aborted) handler.log("[model-failover] event stream ended reason=stream_error")
    }
  })()
  return () => {
    controller.abort()
    handler.cancelAll()
  }
}
