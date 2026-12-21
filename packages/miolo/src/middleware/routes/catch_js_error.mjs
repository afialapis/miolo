import Router from "@koa/router"
import { blue, red, yellow } from "tinguir"

const ERRORS_AS_WARNINGS = ["Minified React error"]
const DEFAULT_MAX_REQUESTS = 10
const DEFAULT_WINDOW_MS = 60 * 1000
const DEFAULT_MAX_TRACKED_IPS = 10000

const _is_plain_object = (val) => val !== null && typeof val === "object" && !Array.isArray(val)

const _strip_ansi_and_controls = (input) => {
  let out = ""
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i)
    // Skip ANSI CSI escape sequences (ESC [ ... final-byte 0x40..0x7E)
    if (code === 0x1b && input.charCodeAt(i + 1) === 0x5b) {
      i += 2
      while (i < input.length) {
        const c = input.charCodeAt(i)
        if (c >= 0x40 && c <= 0x7e) {
          break
        }
        i++
      }
      continue
    }
    if (code <= 0x1f || code === 0x7f) {
      out += " "
    } else {
      out += input[i]
    }
  }
  return out
}

const _sanitize_log_text = (val, maxLen = 500) => {
  if (val === undefined || val === null) {
    return ""
  }
  let str
  if (typeof val === "string") {
    str = val
  } else {
    try {
      str = JSON.stringify(val) ?? String(val)
    } catch (_) {
      str = String(val)
    }
  }
  const clean = _strip_ansi_and_controls(str)
  if (clean.length > maxLen) {
    return `${clean.slice(0, maxLen)}...`
  }
  return clean
}

const _sanitize_line_col = (val) => {
  const num = Number(val)
  if (Number.isInteger(num) && num >= 0) {
    return num
  }
  return "?"
}

function init_route_catch_js_error(app, route, options = {}) {
  const requireAuth = options?.requireAuth === true
  const maxRequests =
    Number.isInteger(options?.max) && options.max > 0 ? options.max : DEFAULT_MAX_REQUESTS
  const windowMs =
    Number.isInteger(options?.duration) && options.duration > 0
      ? options.duration
      : DEFAULT_WINDOW_MS
  const maxTrackedIps =
    Number.isInteger(options?.maxTrackedIps) && options.maxTrackedIps > 0
      ? options.maxTrackedIps
      : DEFAULT_MAX_TRACKED_IPS

  const rateMap = new Map()

  const _check_rate_limit = (ip) => {
    const now = Date.now()
    const existing = rateMap.get(ip)

    if (!existing || existing.resetAt <= now) {
      if (!existing && rateMap.size >= maxTrackedIps) {
        const oldestKey = rateMap.keys().next().value
        rateMap.delete(oldestKey)
      }
      rateMap.set(ip, { count: 1, resetAt: now + windowMs })
      return true
    }

    if (existing.count >= maxRequests) {
      return false
    }

    existing.count += 1
    return true
  }

  async function catch_js_error(ctx) {
    const logger = ctx.miolo.logger

    if (requireAuth && ctx?.session?.authenticated !== true) {
      ctx.status = 401
      ctx.body = { ok: false, error: "Unauthorized" }
      return
    }

    const ip = ctx.request?.ip || ctx.ip || "unknown"
    if (!_check_rate_limit(ip)) {
      ctx.status = 429
      ctx.body = { ok: false, error: "Too Many Requests" }
      return
    }

    const body = ctx.request?.body
    if (!_is_plain_object(body)) {
      ctx.status = 400
      ctx.body = { ok: false, error: "Invalid error payload" }
      return
    }

    let errorObj = _is_plain_object(body.error) ? body.error : undefined
    let warningObj = _is_plain_object(body.warning) ? body.warning : undefined

    if (!errorObj && !warningObj) {
      ctx.status = 400
      ctx.body = { ok: false, error: "Invalid error payload" }
      return
    }

    const safePath = _sanitize_log_text(body.path, 300)
    const safeAgent = _sanitize_log_text(body.agent, 300)

    if (errorObj) {
      const errorMsgText = _sanitize_log_text(errorObj.msg, 500)
      for (const e of ERRORS_AS_WARNINGS) {
        if (errorMsgText.includes(e)) {
          warningObj = errorObj
          errorObj = undefined
          break
        }
      }
    }

    const target = warningObj || errorObj
    const safeMsg = _sanitize_log_text(target.msg, 500)
    const safeFile = _sanitize_log_text(target.file, 300)
    const safeLine = _sanitize_line_col(target.line)
    const safeCol = _sanitize_line_col(target.col)
    const safeDetail = _sanitize_log_text(target.error, 1000)

    if (warningObj) {
      const msg =
        `${yellow("[JS Warning]")} on ${blue(safePath)}: ${JSON.stringify(safeMsg)}\n` +
        `${yellow("[JS Warning]")} File  => ${safeFile}\n` +
        `${yellow("[JS Warning]")} Line  => ${safeLine}\n` +
        `${yellow("[JS Warning]")} Col   => ${safeCol}\n` +
        `${yellow("[JS Warning]")} Error => ${JSON.stringify(safeDetail)}\n` +
        `${yellow("[JS Warning]")} Agent => ${safeAgent}`
      logger.warn(msg)
    } else {
      const msg =
        `${red("[JS Error]")} on ${blue(safePath)}: ${JSON.stringify(safeMsg)}\n` +
        `${red("[JS Error]")} File  => ${safeFile}\n` +
        `${red("[JS Error]")} Line  => ${safeLine}\n` +
        `${red("[JS Error]")} Col   => ${safeCol}\n` +
        `${red("[JS Error]")} Error => ${JSON.stringify(safeDetail)}\n` +
        `${red("[JS Error]")} Agent => ${safeAgent}`
      logger.error(msg)
    }

    ctx.body = { ok: true, data: 1 }
  }

  const catch_js_error_router = new Router()
  catch_js_error_router.post(route, catch_js_error)

  app.use(catch_js_error_router.routes())
}

export { init_route_catch_js_error }
