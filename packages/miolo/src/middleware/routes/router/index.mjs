import Router from "@koa/router"
import { sanitize_log_str } from "../../../engines/logger/redact.mjs"
import attachCrudRoutes from "./crud/attachCrudRoutes.mjs"
import getCrudConfig from "./crud/getCrudConfig.mjs"
import attachQueriesRoutes from "./queries/attachQueriesRoutes.mjs"
import getQueriesConfig from "./queries/getQueriesConfig.mjs"

function _normalize_prefix(raw) {
  if (typeof raw !== "string") {
    return ""
  }
  const trimmed = raw.trim().replace(/^\/+|\/+$/g, "")
  return trimmed.length > 0 ? `/${trimmed.toLowerCase()}` : ""
}

function _collect_route_prefixes(crudConfigs, queriesConfigs) {
  const prefixes = new Set()
  for (const cfg of [...(crudConfigs || []), ...(queriesConfigs || [])]) {
    const p = _normalize_prefix(cfg?.prefix)
    if (p) {
      prefixes.add(p)
    }
  }
  return Array.from(prefixes)
}

function _matches_prefix(rawPath, prefixes) {
  if (prefixes.length === 0 || typeof rawPath !== "string") {
    return false
  }
  const pathLower = rawPath.toLowerCase()
  return prefixes.some((prefix) => pathLower === prefix || pathLower.startsWith(`${prefix}/`))
}

function init_router(app, routes) {
  const logger = app.context.miolo.logger

  // Init the Koa Router
  const router = new Router()
  let apiPrefixes = []

  try {
    // Parse routes
    const crudConfigs = getCrudConfig(routes)
    const queriesConfigs = getQueriesConfig(routes)

    const crudConfigsOk = crudConfigs.length > 0
    const queriesConfigsOk = queriesConfigs.length > 0

    if (!crudConfigsOk && !queriesConfigsOk) {
      throw "[router] Could not get any route from the passed <routes> param"
    }

    if (crudConfigsOk) {
      attachCrudRoutes(router, crudConfigs, logger)
    }

    if (queriesConfigsOk) {
      attachQueriesRoutes(router, queriesConfigs, logger)
    }

    apiPrefixes = _collect_route_prefixes(crudConfigs, queriesConfigs)
  } catch (e) {
    logger.error("[router] Error initing the router.")
    logger.error("[router] routes:")
    logger.error(routes)
    logger.error(e)
  }

  app.use(router.routes())

  // For unmatched requests under API/CRUD prefixes (e.g. /api/*, /crud/*),
  // return 405 Method Not Allowed or 404 Not Found JSON instead of falling through to SSR 200 OK,
  // and record an autoban strike for unauthenticated scanners.
  if (apiPrefixes.length > 0) {
    app.use(async (ctx, next) => {
      if (!_matches_prefix(ctx.path, apiPrefixes)) {
        return await next()
      }

      const matched = router.match(ctx.path, ctx.method)
      const safePath = sanitize_log_str(ctx.path || "/", 200)

      if (matched.path.length > 0) {
        const allowed = new Set()
        for (const layer of matched.path) {
          for (const m of layer.methods || []) {
            if (m !== "HEAD") {
              allowed.add(m)
            }
          }
        }
        if (allowed.size > 0) {
          ctx.set("Allow", Array.from(allowed).join(", "))
        }
        ctx.status = 405
        ctx.body = { ok: false, error: "Method Not Allowed" }
        await ctx.miolo?.autoban?.recordStrike?.(ctx, `405 ${ctx.method} ${safePath}`)
        return
      }

      ctx.status = 404
      ctx.body = { ok: false, error: "Not Found" }
      await ctx.miolo?.autoban?.recordStrike?.(ctx, `404 ${ctx.method} ${safePath}`)
    })
  }
}

export { init_router }
