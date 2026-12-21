import ratelimit from "koa-ratelimit"
import { magenta, yellow } from "tinguir"
import { ipsum_has_ip, ipsum_read_ips } from "../../engines/cron/ipsum.mjs"
import { CUSTOM_BLACKLIST_IPS } from "./custom_blacklist.mjs"
import { get_client_ip, normalize_ip } from "./ip.mjs"

const DEFAULT_AUTH_RATELIMIT_MAX = 20
const DEFAULT_AUTH_RATELIMIT_DURATION = 15 * 60 * 1000
const DEFAULT_MAX_AUTH_TRACKED_IPS = 10000

function _build_ip_set(list) {
  const set = new Set()
  if (!Array.isArray(list)) {
    return set
  }
  for (const raw of list) {
    const ip = normalize_ip(raw)
    if (ip) {
      set.add(ip)
    }
  }
  return set
}

function init_rate_limit_middleware(app, config, authPaths = []) {
  const miolo = app.context.miolo

  ipsum_read_ips(config?.ipsum_folder, undefined, miolo.logger)

  const whitelistSet = _build_ip_set(config?.whitelist_ips)
  const staticBlacklistSet = _build_ip_set([
    ...CUSTOM_BLACKLIST_IPS,
    ...(config?.blacklist_ips || [])
  ])

  const _def_whitelist = (ctx) => {
    const ip = get_client_ip(ctx)
    return whitelistSet.has(ip)
  }

  const _def_blacklist = (ctx) => {
    const ip = get_client_ip(ctx)
    const doit = staticBlacklistSet.has(ip) || ipsum_has_ip(ip)

    if (doit) {
      ctx.miolo.logger.debug(`Rejecting ${yellow("blacklisted")} ${magenta(ip)}`)
    }

    return doit
  }

  const rateLimitDB = new Map()

  const rateLimitConfig = {
    driver: "memory",
    db: rateLimitDB,

    id: (ctx) => get_client_ip(ctx),
    headers: {
      remaining: "Rate-Limit-Remaining",
      reset: "Rate-Limit-Reset",
      total: "Rate-Limit-Total"
    },
    disableHeader: false,

    max: config?.max || 1000,
    duration: config?.duration || 60 * 1000,
    errorMessage: config?.errorMessage || "Rate Limit reached",

    whitelist: config?.whitelist || _def_whitelist,
    blacklist: config?.blacklist || _def_blacklist
  }

  app.use(ratelimit(rateLimitConfig))

  // Stricter rate limit on authentication endpoints (brute-force protection)
  const authCfg = config?.auth
  if (authCfg !== false) {
    const protectedPaths = new Set(
      (Array.isArray(authCfg?.paths) ? authCfg.paths : authPaths).filter(
        (p) => typeof p === "string" && p.length > 0
      )
    )

    if (protectedPaths.size > 0) {
      const authMax =
        Number.isInteger(authCfg?.max) && authCfg.max > 0 ? authCfg.max : DEFAULT_AUTH_RATELIMIT_MAX
      const authDuration =
        Number.isInteger(authCfg?.duration) && authCfg.duration > 0
          ? authCfg.duration
          : DEFAULT_AUTH_RATELIMIT_DURATION
      const maxTracked =
        Number.isInteger(authCfg?.maxTrackedIps) && authCfg.maxTrackedIps > 0
          ? authCfg.maxTrackedIps
          : DEFAULT_MAX_AUTH_TRACKED_IPS

      const authAttempts = new Map()
      const whitelistFn = config?.whitelist || _def_whitelist

      app.use(async (ctx, next) => {
        if (ctx.method === "POST" && protectedPaths.has(ctx.path) && !whitelistFn(ctx)) {
          const ip = get_client_ip(ctx)
          const now = Date.now()
          const entry = authAttempts.get(ip)

          if (!entry || entry.resetAt <= now) {
            if (!entry && authAttempts.size >= maxTracked) {
              const oldest = authAttempts.keys().next().value
              authAttempts.delete(oldest)
            }
            authAttempts.set(ip, { count: 1, resetAt: now + authDuration })
          } else if (entry.count >= authMax) {
            ctx.status = 429
            ctx.set("Retry-After", String(Math.ceil((entry.resetAt - now) / 1000)))
            ctx.body = {
              ok: false,
              error: authCfg?.errorMessage || "Too many authentication attempts"
            }
            return
          } else {
            entry.count += 1
          }
        }
        await next()
      })
    }
  }
}

export { init_rate_limit_middleware }
