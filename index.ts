import { Plugin } from "@opencode/plugin"
import { attachFailover, normalizeOptions, type FailoverOptions } from "./logic.ts"

export default Plugin.define({
  id: "opencode.model-failover",
  setup(ctx) {
    // Validate options early so a typo in opencode.json is reported at load time.
    const config = normalizeOptions(ctx.options ?? {})
    console.error(
      `[model-failover] active dryRun=${config.dryRun} agents=${Object.keys(config.agents).join(",") || "default-only"} default=${config.defaultChain.length}`,
    )
    for (const notice of config.notices) console.error(`[model-failover] notice ${notice}`)
    const handle = attachFailover(ctx as any, {
      ...(ctx.options as FailoverOptions | undefined),
      log: (message) => console.error(message),
    })
    return () => handle.dispose()
  },
})
