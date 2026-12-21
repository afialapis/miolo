import { safe_stringify_redacted, sanitize_log_str } from "../../engines/logger/redact.mjs"

// ssr loader
export const ssr_loader_make = (_app, ssrConfig) => {
  const ssr_loader = async (ctx) => {
    let res = {}
    try {
      if (ssrConfig?.loader) {
        res = await ssrConfig.loader(ctx)
      }
    } catch (e) {
      const tit = "Error produced by loader in ssrConfig"
      const safePath = sanitize_log_str(ctx.path || "/", 500)
      const safeFields = safe_stringify_redacted(ctx.request?.fields || {}, 500)
      const inf = `Path: ${safePath}\nFields: ${safeFields}`
      const det = e?.stack ? `${e.toString()}\n${e.stack}` : e.toString()
      const all = `${tit}\n${inf}\n${det}`

      ctx.miolo.logger.error(all)
    }
    return res
  }

  return ssr_loader
}
