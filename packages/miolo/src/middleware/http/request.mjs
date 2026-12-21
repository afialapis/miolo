import { performance } from "node:perf_hooks"
import { cyan, cyan_light, green, magenta, red, yellow } from "tinguir"

import { geoip_localize_ip } from "../../engines/geoip/index.mjs"
import { safe_stringify_redacted, sanitize_log_str } from "../../engines/logger/redact.mjs"
import { get_client_ip } from "./ip.mjs"

const DEFAULT_MAX_TRACKED_IPS = 10000

const _is_level_enabled = (logger, level) =>
  typeof logger?.isLevelEnabled === "function" ? logger.isLevelEnabled(level) : true

/**
 * Middleware for feed and log the request
 */

function init_request_middleware(app, config) {
  const _def_on_begin = async (_ctx, _times) => {
    return {}
  }
  const _def_on_done = async (_ctx, _begin_result, _times) => {}

  const reqConfig = {
    lazy: config?.lazy || 1,
    slow: config?.slow || 2,
    onStart: config?.onStart || _def_on_begin,
    onDone: config?.onDone || _def_on_done,
    maxTrackedIps:
      Number.isInteger(config?.maxTrackedIps) && config.maxTrackedIps > 0
        ? config.maxTrackedIps
        : DEFAULT_MAX_TRACKED_IPS,
    geoip: config?.geoip || {
      enabled: false
    }
  }

  let totalRequests = 0
  const ipCounters = new Map()

  async function request_middleware(ctx, next) {
    const logger = ctx.miolo.logger
    const ip = get_client_ip(ctx)
    const started = performance.now()

    // Keep bounded per-IP request counters
    totalRequests += 1
    const prevCount = ipCounters.get(ip) || 0
    if (prevCount === 0 && ipCounters.size >= reqConfig.maxTrackedIps) {
      const oldestIp = ipCounters.keys().next().value
      ipCounters.delete(oldestIp)
    }
    const ipCount = prevCount + 1
    ipCounters.set(ip, ipCount)

    // Attach some info to request
    ctx.requestId = totalRequests
    ctx.request.ip = ip

    // If wanted, geo localize ip
    const geo_enabled = reqConfig?.geoip?.enabled === true
    let geo_info = {}
    if (geo_enabled) {
      geo_info = geoip_localize_ip(ip, reqConfig.geoip, logger)
    }
    ctx.request.geoip = geo_info

    // Log something
    const rawClurl =
      ctx.request.url.indexOf("?") >= 0
        ? ctx.request.url.substr(0, ctx.request.url.indexOf("?"))
        : ctx.request.url
    const clurl = sanitize_log_str(rawClurl, 500)
    const geo_string = geo_enabled
      ? geo_info?.local === true
        ? ""
        : geo_info?.country
          ? geo_info?.city
            ? ` (${geo_info?.city}, ${geo_info.country})`
            : ` (${geo_info.country})`
          : ""
      : ""
    const sreq = `${magenta(ip)}${geo_string} ${cyan(ctx.request.method)} ${cyan(clurl)} [${cyan_light(ipCount)}/${cyan_light(ctx.requestId)}]`

    logger.info(`${sreq} - START`)
    if (_is_level_enabled(logger, "debug")) {
      const sbody = safe_stringify_redacted(ctx.request.body, 1000)
      logger.debug(`${sreq} - Body: ${sbody}`)
    }

    const begin_result = await reqConfig.onStart(ctx, {
      started,
      description: "pending"
    })

    await next()

    const user = ctx?.session?.user
    let uid_desc = ""
    if (user !== undefined && user !== null) {
      if (user?.id) {
        uid_desc = ` - uid ${user?.id}`
      } else if (user?.token) {
        uid_desc = ` - token [REDACTED]`
      }
    }
    const status = ctx.response.status
    let ststr = status
    let stcolor
    if (status === 200) {
      stcolor = green
    } else if (status > 200 && status <= 299) {
      stcolor = yellow
      if (ctx.response.redirected && ctx.response.url) {
        ststr += ` -> ${sanitize_log_str(ctx.response.url, 300)}`
      }
    } else {
      stcolor = red
    }
    const stdesc = `[${stcolor(ststr)}]`

    const elapsed = parseFloat((performance.now() - started) / 1000.0).toFixed(2)

    const tcolor = elapsed < reqConfig.lazy ? green : elapsed < reqConfig.slow ? yellow : red

    const tname = elapsed < reqConfig.lazy ? "Ok" : elapsed < reqConfig.slow ? "lazy" : "slow"

    const debugEnabled = _is_level_enabled(logger, "debug")
    const sillyEnabled = _is_level_enabled(logger, "silly")
    if (debugEnabled || sillyEnabled) {
      const ssession = safe_stringify_redacted(ctx.session)
      if (debugEnabled) {
        logger.debug(`${sreq} - Session: ${ssession.slice(0, 150)}...`)
      }
      if (sillyEnabled) {
        logger.silly(`${sreq} - Session: ${ssession}`)
      }

      const rbody = safe_stringify_redacted(ctx.body, sillyEnabled ? 4096 : 200)
      if (debugEnabled) {
        logger.debug(`${sreq} - Response: ${rbody.slice(0, 150)}...`)
      }
      if (sillyEnabled) {
        logger.silly(`${sreq} - Response: ${rbody}`)
      }
    }

    await reqConfig.onDone(ctx, begin_result, {
      started,
      elapsed,
      description: tname
    })

    logger.info(`${sreq} - DONE ${stdesc}${uid_desc} (${tcolor(tname)}: ${tcolor(elapsed)})`)
  }

  app.use(request_middleware)
}

export { init_request_middleware }
