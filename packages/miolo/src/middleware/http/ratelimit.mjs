import ratelimit from "koa-ratelimit"
import { magenta, yellow } from "tinguir"
import { ipsum_has_ip, ipsum_read_ips } from "../../engines/cron/ipsum.mjs"
import { sanitize_log_str } from "../../engines/logger/redact.mjs"
import { create_autoban_manager, is_scanner_probe_path } from "./autoban.mjs"
import { CUSTOM_BLACKLIST_IPS } from "./custom_blacklist.mjs"
import { get_client_ip, normalize_ip } from "./ip.mjs"

const DEFAULT_AUTH_RATELIMIT_MAX = 20
const DEFAULT_AUTH_RATELIMIT_DURATION = 15 * 60 * 1000
const DEFAULT_MAX_AUTH_TRACKED_IPS = 10000
const DEFAULT_MAX_RATELIMIT_TRACKED_IPS = 50000
const BLACKLIST_LOG_THROTTLE_MS = 60 * 1000

function _normalize_route_path(rawPath) {
  if (typeof rawPath !== "string" || rawPath.length === 0) {
    return "/"
  }
  const trimmed = rawPath.replace(/\/+$/, "").toLowerCase()
  return trimmed.length > 0 ? trimmed : "/"
}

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

class BoundedRateLimitMap extends Map {
  constructor(maxSize) {
    super()
    this.maxSize = maxSize
  }

  pruneExpired(nowSec = Date.now() / 1000) {
    for (const [key, entry] of this) {
      if (entry && typeof entry.reset === "number" && entry.reset <= nowSec) {
        super.delete(key)
      }
    }
  }

  set(key, value) {
    if (!this.has(key) && this.size >= this.maxSize) {
      this.pruneExpired()
      if (this.size >= this.maxSize) {
        const oldest = this.keys().next().value
        if (oldest !== undefined) {
          super.delete(oldest)
        }
      }
    }
    return super.set(key, value)
  }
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

  const whitelistFn = config?.whitelist || _def_whitelist
  const autoban = create_autoban_manager(config?.autoban, miolo.logger, whitelistFn)
  app.context.miolo.autoban = autoban

  const blacklistLogTimes = new Map()
  const _should_log_blacklist = (ip) => {
    const now = Date.now()
    const prev = blacklistLogTimes.get(ip) || 0
    if (now - prev >= BLACKLIST_LOG_THROTTLE_MS) {
      if (blacklistLogTimes.size >= 5000) {
        const oldest = blacklistLogTimes.keys().next().value
        if (oldest !== undefined) blacklistLogTimes.delete(oldest)
      }
      blacklistLogTimes.set(ip, now)
      return true
    }
    return false
  }

  const _def_blacklist = (ctx) => {
    const ip = get_client_ip(ctx)
    const isStatic = staticBlacklistSet.has(ip)
    const isIpsum = !isStatic && ipsum_has_ip(ip)
    const isAutoBanned = !isStatic && !isIpsum && autoban.isBanned(ip)

    if (isStatic || isIpsum) {
      const source = isStatic ? "static" : "ipsum"
      const safePath = sanitize_log_str(ctx.path || "/", 200)
      if (_should_log_blacklist(ip)) {
        ctx.miolo.logger.warn(
          `[ratelimit] Rejecting ${yellow("blacklisted")} ${magenta(ip)} (${source}) on ${ctx.method} ${safePath}`
        )
      } else {
        ctx.miolo.logger.debug(
          `[ratelimit] Rejecting ${yellow("blacklisted")} ${magenta(ip)} (${source}) on ${ctx.method} ${safePath}`
        )
      }
      return true
    }

    if (isAutoBanned) {
      const safePath = sanitize_log_str(ctx.path || "/", 200)
      if (autoban.shouldLogBanRejection(ip)) {
        ctx.miolo.logger.warn(
          `[ratelimit][autoban] Rejecting ${yellow("auto-banned")} ${magenta(ip)} on ${ctx.method} ${safePath}`
        )
      } else {
        ctx.miolo.logger.debug(
          `[ratelimit][autoban] Rejecting ${yellow("auto-banned")} ${magenta(ip)} on ${ctx.method} ${safePath}`
        )
      }
      return true
    }

    return false
  }

  const maxTrackedGeneral =
    Number.isInteger(config?.maxTrackedIps) && config.maxTrackedIps > 0
      ? config.maxTrackedIps
      : DEFAULT_MAX_RATELIMIT_TRACKED_IPS
  const duration = config?.duration || 60 * 1000

  const rateLimitDB = new BoundedRateLimitMap(maxTrackedGeneral)
  const sweepTimer = setInterval(
    () => {
      rateLimitDB.pruneExpired()
    },
    Math.max(duration, 60 * 1000)
  )
  sweepTimer.unref?.()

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
    duration,
    errorMessage: config?.errorMessage || "Rate Limit reached",

    whitelist: whitelistFn,
    blacklist: config?.blacklist || _def_blacklist,

    onLimited: (ctx) => {
      const ip = get_client_ip(ctx)
      const safePath = sanitize_log_str(ctx.path || "/", 200)
      const retryAfter = ctx.state?.rateLimit?.after ?? "?"
      ctx.miolo.logger.warn(
        `[ratelimit] Rate limit exceeded (429) for ${magenta(ip)} on ${ctx.method} ${safePath} (retry in ${retryAfter}s)`
      )
    }
  }

  app.use(ratelimit(rateLimitConfig))

  // Early interception of obvious vulnerability scanner probes (.php, /.git, /.env, /wp-*, etc.)
  // Returns 404 immediately before body parsing and React SSR, and records an autoban strike.
  if (autoban.enabled) {
    app.use(async (ctx, next) => {
      if (is_scanner_probe_path(ctx.path, autoban.extraProbePatterns)) {
        const safePath = sanitize_log_str(ctx.path || "/", 200)
        await autoban.recordStrike(ctx, `probe ${ctx.method} ${safePath}`)
        ctx.status = 404
        ctx.body = "Not Found"
        return
      }
      await next()
    })
  }

  // Stricter rate limit on authentication endpoints (brute-force protection)
  const authCfg = config?.auth
  if (authCfg !== false) {
    const rawProtectedPaths = [
      ...(Array.isArray(authPaths) ? authPaths : []),
      ...(Array.isArray(authCfg?.paths) ? authCfg.paths : [])
    ]
    const protectedPaths = new Set(
      rawProtectedPaths
        .filter((p) => typeof p === "string" && p.length > 0)
        .map(_normalize_route_path)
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

      app.use(async (ctx, next) => {
        if (
          ctx.method === "POST" &&
          protectedPaths.has(_normalize_route_path(ctx.path)) &&
          !(await whitelistFn(ctx))
        ) {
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
            const retryAfter = Math.ceil((entry.resetAt - now) / 1000)
            const safePath = sanitize_log_str(ctx.path || "/", 200)
            ctx.miolo.logger.warn(
              `[ratelimit][auth] Brute-force rate limit exceeded (429) for ${magenta(ip)} on ${ctx.method} ${safePath} (retry in ${retryAfter}s)`
            )
            ctx.status = 429
            ctx.set("Retry-After", String(retryAfter))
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
