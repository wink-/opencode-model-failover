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

/** Every error type OpenCode 2.6.x emits from its provider-error normalizer (strong, transient and request/policy types). */
export const KNOWN_ERROR_TYPES = new Set<string>([
  ...STRONG_ERROR_TYPES,
  "provider.rate-limit",
  "provider.timeout",
  "provider.transport",
  "provider.internal",
  "provider.unknown",
  "provider.invalid-output",
  "provider.invalid-request",
  "provider.content-filter",
])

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
  /** Load-time observations that are not errors (reason codes only); logged at startup and shown by the status tool. */
  notices: string[]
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

function validProviderID(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && !/\s/.test(value) && !value.includes("/") && !value.includes("#")
}

function validModelID(value: unknown): value is string {
  // Model ids may contain "/" (OpenRouter and Vercel-style ids such as anthropic/claude-sonnet-4); "#" starts the variant.
  return typeof value === "string" && value.length > 0 && !/\s/.test(value) && !value.includes("#") && !value.startsWith("/") && !value.endsWith("/")
}

export function parseModelRef(raw: unknown, where: string): ModelRef {
  if (typeof raw === "string") {
    // Same split as OpenCode's Model.Ref.parse: provider ends at the first "/", the variant starts at the first "#" after it.
    const trimmed = raw.trim()
    const slash = trimmed.indexOf("/")
    if (slash <= 0) throw new Error(`${where}: invalid model reference ${JSON.stringify(raw)}; expected provider/model[#variant]`)
    const providerID = trimmed.slice(0, slash)
    if (!validProviderID(providerID)) throw new Error(`${where}: invalid model reference ${JSON.stringify(raw)}; expected provider/model[#variant]`)
    let rest = trimmed.slice(slash + 1)
    let variant: string | undefined
    const hash = rest.indexOf("#")
    if (hash >= 0) {
      variant = rest.slice(hash + 1)
      rest = rest.slice(0, hash)
      if (!variant || /\s/.test(variant) || variant.includes("#")) throw new Error(`${where}: invalid variant in ${JSON.stringify(raw)}`)
    }
    const id = rest
    if (!validModelID(id)) throw new Error(`${where}: invalid model reference ${JSON.stringify(raw)}; expected provider/model[#variant]`)
    const out: ModelRef = { providerID, id }
    const nv = normVariant(variant)
    if (nv) out.variant = nv
    return out
  }
  if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>
    for (const key of Object.keys(obj)) if (key !== "providerID" && key !== "id" && key !== "variant") throw new Error(`${where}: unknown model field ${JSON.stringify(key)}; expected {providerID,id,variant?}`)
    const providerID = obj.providerID
    const id = obj.id
    const variant = obj.variant
    if (!validProviderID(providerID)) throw new Error(`${where}: invalid providerID`)
    if (!validModelID(id)) throw new Error(`${where}: invalid model id`)
    if (variant !== undefined && (typeof variant !== "string" || !variant || /\s/.test(variant) || variant.includes("#"))) throw new Error(`${where}: invalid variant`)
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

const ERROR_TYPE_FORMAT = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/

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
      if (!agent || /\s/.test(agent) || agent === "__proto__") throw new Error(`invalid agent id ${JSON.stringify(agent)}`)
      agents[agent] = parseChain(chain, `agents.${agent}`)
    }
  }
  const parseIds = (value: unknown, name: string): Set<string> | undefined => {
    if (value === undefined) return undefined
    // Ids (agents, sessions, error types) never contain whitespace; a padded or blank entry could never match, so fail closed at load.
    if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || !item || /\s/.test(item))) throw new Error(`${name} must be an array of non-empty strings without whitespace`)
    return new Set(value as string[])
  }
  const rawErrors = parseIds(opts.errors, "errors")
  if (rawErrors && rawErrors.size > 0) {
    for (const type of rawErrors) if (!ERROR_TYPE_FORMAT.test(type)) throw new Error(`errors contains an invalid error type ${JSON.stringify(type)}; expected a lowercase type such as provider.quota`)
  }
  const errors = rawErrors ?? new Set<string>(STRONG_ERROR_TYPES)
  if (errors.size === 0) throw new Error("errors must not be empty (disable the plugin with an empty chain instead)")
  const numberOption = (value: unknown, name: string, fallback: number): number => {
    if (value === undefined) return fallback
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive number`)
    return value
  }
  const allowAgents = parseIds(opts.allowAgents, "allowAgents")
  const notices: string[] = []
  if (defaultChain.length > 0 && allowAgents === undefined) notices.push("default_chain_without_allowAgents: the default chain applies to every agent except excludeAgents")
  for (const type of errors) if (!KNOWN_ERROR_TYPES.has(type)) notices.push(`unknown_error_type:${type}`)
  return {
    dryRun: opts.dryRun === true,
    defaultChain,
    agents,
    allowAgents,
    allowSessions: parseIds(opts.allowSessions, "allowSessions"),
    excludeSessions: parseIds(opts.excludeSessions, "excludeSessions") ?? new Set<string>(),
    excludeAgents: parseIds(opts.excludeAgents, "excludeAgents") ?? new Set<string>(),
    errors,
    ttlMs: numberOption(opts.ttlMs, "ttlMs", 15 * 60_000),
    timestampToleranceMs: numberOption(opts.timestampToleranceMs, "timestampToleranceMs", 5_000),
    notices,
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

type ToolLike = { name?: string }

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
  /** OpenCode 2.6.x tool registry; optional so older hosts and test doubles load without it. */
  tool?: {
    transform(callback: (editor: { add(tool: unknown): void }) => void): Promise<{ dispose?: () => Promise<void> | void } | undefined>
    list?(): Promise<readonly ToolLike[]>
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

/** Process-lifetime counters; reason codes and counts only (no session/message ids, prompts, credentials or provider bodies). */
export type FailoverStats = {
  startedAt: number
  lastEventAt?: number
  lastSwitchAt?: number
  eventsSeen: number
  eventsStale: number
  candidates: number
  switches: number
  switchesVerified: number
  dryRunIntents: number
  writeFailures: number
  /** Count of skipped attempts keyed by reason code, sorted by key. */
  skipped: Record<string, number>
  streamRestarts: number
  handlerErrors: number
  /** Gauge: executions currently tracked (bounded; swept by TTL once the bound is reached). */
  trackedExecutions: number
}

export type FailoverStatus = {
  dryRun: boolean
  locationDirectory?: string
  errors: string[]
  chains: Record<string, ModelRef[]>
  allowAgents?: string[]
  allowSessions?: number
  excludeAgents: string[]
  excludeSessions: number
  ttlMs: number
  timestampToleranceMs: number
  notices: string[]
  statusTool: boolean
  stats: FailoverStats
}

export const STATUS_TOOL_NAME = "model_failover_status"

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

export const SUBSCRIBED_EVENTS = [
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

const MAX_TRACKED = 2000

function iso(time: number | undefined): string {
  return typeof time === "number" && Number.isFinite(time) ? new Date(time).toISOString() : "never"
}

/** Render a status snapshot as concise text. Session allow/exclude lists are shown as counts only. */
export function formatStatus(status: FailoverStatus): string {
  const s = status.stats
  const skipped = Object.entries(s.skipped)
  const lines = [
    `model-failover status dryRun=${status.dryRun}${status.locationDirectory ? ` location=${status.locationDirectory}` : ""}`,
    `errors: ${status.errors.join(", ")}`,
    "chains:",
    ...Object.entries(status.chains).map(([agent, chain]) => `  ${agent}: ${chain.length ? chain.map(formatModel).join(" -> ") : "(disabled)"}`),
    `lists: allowAgents=${status.allowAgents?.join(",") ?? "(unset)"} allowSessions=${status.allowSessions === undefined ? "(unset)" : status.allowSessions} excludeAgents=${status.excludeAgents.join(",") || "none"} excludeSessions=${status.excludeSessions}`,
    `bounds: ttlMs=${status.ttlMs} timestampToleranceMs=${status.timestampToleranceMs}`,
    ...(status.notices.length ? [`notices: ${status.notices.join("; ")}`] : []),
    `counters since ${iso(s.startedAt)}: events=${s.eventsSeen} stale=${s.eventsStale} candidates=${s.candidates} switches=${s.switches} verified=${s.switchesVerified} dryRun=${s.dryRunIntents} writeFailures=${s.writeFailures} handlerErrors=${s.handlerErrors} streamRestarts=${s.streamRestarts} tracked=${s.trackedExecutions}`,
    `skipped: ${skipped.length ? skipped.map(([reason, count]) => `${reason}=${count}`).join(" ") : "none"}`,
    `last: event=${iso(s.lastEventAt)} switch=${iso(s.lastSwitchAt)} statusTool=${status.statusTool ? "registered" : "unavailable"}`,
  ]
  return lines.join("\n")
}

export function createFailoverHandler(ctx: PluginContextLike, rawOptions: FailoverOptions | unknown = {}) {
  const options = rawOptions as FailoverOptions
  const config = normalizeOptions(options)
  const log = options.log ?? ((message: string) => console.error(message))
  const now = options.now ?? (() => Date.now())
  const executions = new Map<string, ExecutionInfo>()
  const attempts = new Map<string, Attempt>()
  const processed = new Set<string>()
  const lastSeq = new Map<string, number>()
  const skipped = new Map<string, number>()
  const stats: FailoverStats = {
    startedAt: now(),
    eventsSeen: 0,
    eventsStale: 0,
    candidates: 0,
    switches: 0,
    switchesVerified: 0,
    dryRunIntents: 0,
    writeFailures: 0,
    skipped: {},
    streamRestarts: 0,
    handlerErrors: 0,
    trackedExecutions: 0,
  }
  let nextToken = 0
  let disposed = false
  let statusTool = false
  let statusToolDispose: (() => Promise<void> | void) | undefined

  function count(reason: string) {
    skipped.set(reason, (skipped.get(reason) ?? 0) + 1)
  }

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

  /** Drop executions whose terminal event was never observed (deleted session, missed event) once they are older than the TTL. */
  function sweepExecutions(wall: number) {
    if (executions.size < MAX_TRACKED) return
    for (const [sid, info] of executions) if (wall - info.startedAt > config.ttlMs) executions.delete(sid)
  }

  async function modelAvailable(model: ModelRef): Promise<boolean> {
    if (!ctx.model || typeof ctx.model.list !== "function") return true
    try {
      const result = await ctx.model.list({ types: ["chat"] })
      const models = Array.isArray(result) ? result : result?.data
      if (!Array.isArray(models)) {
        log("[model-failover] skipped reason=model_list_malformed")
        count("model_list_malformed")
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
      count("model_list_error")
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

  async function readSession(sid: string): Promise<{ ok: true; session: SessionLike } | { ok: false }> {
    try {
      return { ok: true, session: await ctx.session.get({ sessionID: sid }) }
    } catch {
      log("[model-failover] skipped reason=session_read_error")
      count("session_read_error")
      return { ok: false }
    }
  }

  async function handleEvent(event: FailoverEvent): Promise<boolean> {
    if (disposed) return false
    if (!ownsLocation(ctx, event)) return false
    const sid = event.data?.sessionID
    if (!sid || typeof sid !== "string") return false
    const seq = event.durable?.seq
    if (typeof seq === "number") {
      const last = lastSeq.get(sid)
      if (last !== undefined && seq <= last) {
        stats.eventsStale++
        return false
      }
      lastSeq.set(sid, seq)
      trimSet(lastSeq, MAX_TRACKED)
    }
    const wall = now()
    stats.eventsSeen++
    stats.lastEventAt = wall
    const eventAt = typeof event.created === "number" ? event.created : wall

    if (event.type === "session.execution.started") {
      cancelAttempt(sid)
      sweepExecutions(wall)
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
    stats.candidates++
    const dedupeKey = `${sid}:${current.startKey}`
    if (processed.has(dedupeKey)) {
      count("duplicate")
      return false
    }
    processed.add(dedupeKey)
    trimSet(processed, MAX_TRACKED)
    if (attempts.has(sid)) {
      count("attempt_busy")
      return false
    }
    if (config.excludeSessions.has(sid)) {
      count("session_excluded")
      return false
    }
    if (config.allowSessions && !config.allowSessions.has(sid)) {
      count("session_not_allowed")
      return false
    }
    const token = current.token
    const step = current.step
    const failed = current.failedStep
    if (wall - current.startedAt > config.ttlMs || wall - failed.failedAt > config.ttlMs) {
      log("[model-failover] skipped reason=ttl_expired")
      count("ttl_expired")
      return false
    }
    const agent = step.agent
    if (config.excludeAgents.has(agent)) {
      count("agent_excluded")
      return false
    }
    if (config.allowAgents && !config.allowAgents.has(agent)) {
      count("agent_not_allowed")
      return false
    }
    const currentModel = step.model
    const chain = chainFor(agent, config)
    if (chain.length === 0) {
      count("no_chain")
      return false
    }
    // Same-provider fallback is allowed only when both the step and the execution error are model/route-scoped; otherwise treat the provider as exhausted.
    const stepType = (failed.error as { type?: unknown } | undefined)?.type
    const errorType = (event.data?.error as { type?: unknown } | undefined)?.type
    const modelScoped = typeof stepType === "string" && MODEL_SCOPED_ERROR_TYPES.has(stepType) && typeof errorType === "string" && MODEL_SCOPED_ERROR_TYPES.has(errorType)
    const target = nextFallback(currentModel, chain, modelScoped && typeof errorType === "string" ? errorType : "")
    if (!target) {
      count("no_target")
      return false
    }
    const attempt: Attempt = { token, cancelled: false }
    attempts.set(sid, attempt)
    try {
      if (!(await modelAvailable(target))) {
        log("[model-failover] skipped reason=target_unavailable")
        count("target_unavailable")
        return false
      }
      if (attempt.cancelled || attempts.get(sid) !== attempt || disposed) {
        log("[model-failover] skipped reason=attempt_cancelled")
        count("attempt_cancelled")
        return false
      }
      const first = await readSession(sid)
      if (!first.ok) return false
      const session = first.session
      if (!sessionMatches(session, step, currentModel, eventAt, current.startedAt, failed.failedAt)) {
        log("[model-failover] skipped reason=session_mismatch")
        count("session_mismatch")
        return false
      }
      if (attempt.cancelled || attempts.get(sid) !== attempt || disposed) {
        log("[model-failover] skipped reason=attempt_cancelled")
        count("attempt_cancelled")
        return false
      }
      const second = await readSession(sid)
      if (!second.ok) return false
      const fresh = second.session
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
        count("session_changed")
        return false
      }
      if (attempt.cancelled || attempts.get(sid) !== attempt || disposed) {
        log("[model-failover] skipped reason=attempt_cancelled")
        count("attempt_cancelled")
        return false
      }
      const err = event.data?.error as { type?: unknown; status?: unknown }
      const reason = `${typeof err?.type === "string" ? err.type : "error"}${typeof err?.status === "number" ? `_${err.status}` : ""}`
      if (config.dryRun) {
        stats.dryRunIntents++
        stats.lastSwitchAt = wall
        log(`[model-failover] dryRun agent=${agent} would switch ${formatModel(currentModel)} -> ${formatModel(target)} reason=${reason}`)
        return true
      }
      const from = formatModel(currentModel)
      const to = formatModel(target)
      try {
        await ctx.session.switchModel({ sessionID: sid, model: target })
      } catch {
        // Verify once on write failure/uncertainty; never retry.
        stats.writeFailures++
        try {
          const check = await ctx.session.get({ sessionID: sid })
          if (check?.model && sameModel(check.model, target)) {
            stats.switchesVerified++
            stats.lastSwitchAt = wall
            log(`[model-failover] switched agent=${agent} ${from} -> ${to} reason=${reason}_write_uncertain_verified`)
            return true
          }
        } catch {}
        log(`[model-failover] switch failed agent=${agent} ${from} -> ${to} reason=${reason} write=error`)
        return false
      }
      stats.switches++
      stats.lastSwitchAt = wall
      log(`[model-failover] switched agent=${agent} ${from} -> ${to} reason=${reason}`)
      return true
    } finally {
      if (attempts.get(sid) === attempt) attempts.delete(sid)
    }
  }

  function cancelAll() {
    disposed = true
    for (const a of attempts.values()) a.cancelled = true
    attempts.clear()
  }

  function noteHandlerError() {
    stats.handlerErrors++
    log("[model-failover] skipped reason=handler_error")
  }

  function noteStreamRestart(reason: "stream_ended" | "stream_error") {
    stats.streamRestarts++
    log(`[model-failover] event stream ${reason === "stream_error" ? "error" : "ended"} reason=${reason}; resubscribing`)
  }

  function status(): FailoverStatus {
    return {
      dryRun: config.dryRun,
      locationDirectory: ctx.location?.directory,
      errors: [...config.errors],
      chains: { default: config.defaultChain.map((m) => ({ ...m })), ...Object.fromEntries(Object.entries(config.agents).map(([agent, chain]) => [agent, chain.map((m) => ({ ...m }))])) },
      allowAgents: config.allowAgents ? [...config.allowAgents] : undefined,
      allowSessions: config.allowSessions?.size,
      excludeAgents: [...config.excludeAgents],
      excludeSessions: config.excludeSessions.size,
      ttlMs: config.ttlMs,
      timestampToleranceMs: config.timestampToleranceMs,
      notices: [...config.notices],
      statusTool,
      stats: { ...stats, trackedExecutions: executions.size, skipped: Object.fromEntries([...skipped.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) },
    }
  }

  async function setStatusTool(registered: boolean, dispose?: () => Promise<void> | void) {
    statusTool = registered
    statusToolDispose = dispose
  }

  async function disposeStatusTool() {
    const dispose = statusToolDispose
    statusToolDispose = undefined
    statusTool = false
    if (!dispose) return
    try {
      await dispose()
    } catch {}
  }

  function statusToolListed(): Promise<boolean> {
    if (!statusTool || !ctx.tool || typeof ctx.tool.list !== "function") return Promise.resolve(false)
    return ctx.tool
      .list()
      .then((tools) => Array.isArray(tools) && tools.some((tool) => tool && tool.name === STATUS_TOOL_NAME))
      .catch(() => false)
  }

  return { handleEvent, config, log, cancelAll, cancelAttempt, status, noteHandlerError, noteStreamRestart, setStatusTool, statusToolListed, disposeStatusTool }
}

export type FailoverHandler = ReturnType<typeof createFailoverHandler>

/**
 * Register the read-only `model_failover_status` tool when the host provides the 2.6.x tool registry.
 * Returns "registered" | "listed" (verified through ctx.tool.list) | "unavailable" | "error".
 */
export async function registerStatusTool(ctx: PluginContextLike, handler: FailoverHandler): Promise<"registered" | "listed" | "unavailable" | "error"> {
  if (!ctx.tool || typeof ctx.tool.transform !== "function") {
    handler.log(`[model-failover] status tool unavailable name=${STATUS_TOOL_NAME} reason=no_tool_registry`)
    return "unavailable"
  }
  try {
    const registration = await ctx.tool.transform((editor) => {
      editor.add({
        name: STATUS_TOOL_NAME,
        description:
          "Read-only model-failover status: dryRun, trigger error types, configured chains (agent -> provider/model#variant), allow/deny lists (session lists as counts), reason-code counters (candidates, switches, skipped, dry-run intents, write failures) and last event/switch time. No session ids, prompts, credentials or provider bodies.",
        options: { codemode: true },
        input: { type: "object", properties: { format: { type: "string", enum: ["text", "json"] } }, additionalProperties: false },
        execute: async (input?: { format?: "text" | "json" }) => {
          const snapshot = handler.status()
          return { content: input?.format === "json" ? JSON.stringify(snapshot) : formatStatus(snapshot) }
        },
      })
    })
    if (registration?.dispose) {
      const dispose = registration.dispose
      await handler.setStatusTool(true, () => dispose.call(registration))
    } else {
      await handler.setStatusTool(true)
    }
    const listed = await handler.statusToolListed()
    handler.log(`[model-failover] status tool registered name=${STATUS_TOOL_NAME} listed=${listed ? "true" : "unverified"}`)
    return listed ? "listed" : "registered"
  } catch {
    handler.log(`[model-failover] status tool unavailable name=${STATUS_TOOL_NAME} reason=tool_register_error`)
    return "error"
  }
}

export type FailoverHandle = {
  /** Backward-compatible dispose call. */
  (): void
  dispose(): void
  status(): FailoverStatus
}

const STREAM_RESTART_MIN_MS = 1_000
const STREAM_RESTART_MAX_MS = 60_000

export function attachFailover(ctx: PluginContextLike, rawOptions: FailoverOptions | unknown = {}): FailoverHandle {
  const options = rawOptions as FailoverOptions
  const handler = createFailoverHandler(ctx, options)
  const controller = new AbortController()
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms)
      controller.signal.addEventListener("abort", () => {
        clearTimeout(timer)
        resolve()
      }, { once: true })
    })
  void (async () => {
    let delay = STREAM_RESTART_MIN_MS
    while (!controller.signal.aborted) {
      let outcome: "stream_ended" | "stream_error" = "stream_ended"
      try {
        const events = ctx.event.subscribe({ types: SUBSCRIBED_EVENTS, signal: controller.signal })
        for await (const event of events) {
          // Do not await handler work: state updates and invalidation events must keep flowing while a switch is pending.
          void handler.handleEvent(event).catch(() => handler.noteHandlerError())
        }
      } catch {
        outcome = "stream_error"
      }
      if (controller.signal.aborted) return
      // A dead subscription means no failover at all until reload; resubscribe with capped backoff. Replayed events are
      // deduplicated by durable.seq and bounded by the TTL, so a restart cannot cause an extra switch.
      handler.noteStreamRestart(outcome)
      await sleep(delay)
      delay = Math.min(delay * 2, STREAM_RESTART_MAX_MS)
    }
  })()
  void registerStatusTool(ctx, handler)
  const handle = () => handle.dispose()
  handle.dispose = () => {
    controller.abort()
    handler.cancelAll()
    void handler.disposeStatusTool()
  }
  handle.status = () => handler.status()
  return handle
}
