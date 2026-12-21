import koa_cors from "@koa/cors"
import koa_proxy from "koa-proxies"

const STATE_CHANGING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"])

const _if_options = (http, field, callback) => {
  try {
    const val = http[field]
    if (val !== undefined && val !== false) {
      return callback(val)
    }
  } catch (_) {}
}

const _cors_options = (options) => {
  if (typeof options === "object") {
    return options
  }
  return {}
}

const _proxy_options = (options) => {
  if (options === undefined) {
    options = {}
  }

  const tpath = options?.path || "/"

  const target = options?.target || "https://proxy.miolo.com"
  const changeOrigin = options?.changeOrigin !== undefined ? options.changeOrigin : true
  const logs = options?.logs !== undefined ? options.logs : true

  const toptions = {
    target,
    changeOrigin,
    logs
  }

  return [tpath, toptions]
}

const _is_origin_in_allowlist = (origin, allowedOrigins) => {
  if (!origin || !allowedOrigins) {
    return false
  }
  if (Array.isArray(allowedOrigins)) {
    return allowedOrigins.some((entry) =>
      entry instanceof RegExp ? entry.test(origin) : entry === origin
    )
  }
  if (typeof allowedOrigins === "function") {
    return Boolean(allowedOrigins(origin))
  }
  return false
}

const _is_same_origin_host = (origin, host) => {
  if (!origin || !host) {
    return false
  }
  try {
    const parsed = new URL(origin)
    const normalizedHost = host.split(",")[0].trim().toLowerCase()
    return parsed.host.toLowerCase() === normalizedHost
  } catch (_) {
    return false
  }
}

const _init_security_headers_middleware = (app, securityHeadersConfig) => {
  if (securityHeadersConfig === false) {
    return
  }

  const cfg = typeof securityHeadersConfig === "object" ? securityHeadersConfig : {}
  const frameOptions = cfg.frameOptions ?? "DENY"
  const referrerPolicy = cfg.referrerPolicy ?? "strict-origin-when-cross-origin"
  const permissionsPolicy = cfg.permissionsPolicy ?? "camera=(), microphone=(), geolocation=()"
  const hsts = cfg.hsts ?? "max-age=31536000; includeSubDomains"
  const csp = cfg.csp

  app.use(async (ctx, next) => {
    ctx.set("X-Content-Type-Options", "nosniff")
    ctx.set("X-DNS-Prefetch-Control", "off")
    if (frameOptions) {
      ctx.set("X-Frame-Options", frameOptions)
    }
    if (referrerPolicy) {
      ctx.set("Referrer-Policy", referrerPolicy)
    }
    if (permissionsPolicy) {
      ctx.set("Permissions-Policy", permissionsPolicy)
    }
    if (csp) {
      ctx.set("Content-Security-Policy", csp)
    }
    if (hsts && ctx.secure) {
      ctx.set("Strict-Transport-Security", hsts)
    }
    await next()
  })
}

const _init_csrf_middleware = (app, csrfConfig, logger) => {
  if (csrfConfig === false || csrfConfig?.enabled === false) {
    return
  }

  const cfg = typeof csrfConfig === "object" ? csrfConfig : {}
  const allowedOrigins = cfg.allowedOrigins
  const exemptPaths = Array.isArray(cfg.exemptPaths) ? cfg.exemptPaths : []

  const _is_exempt = (path) =>
    exemptPaths.some((p) => (p instanceof RegExp ? p.test(path) : p === path))

  app.use(async (ctx, next) => {
    if (!STATE_CHANGING_METHODS.has(ctx.method) || _is_exempt(ctx.path)) {
      return await next()
    }

    const secFetchSite = ctx.headers["sec-fetch-site"]
    const origin = ctx.headers.origin

    if (secFetchSite) {
      if (secFetchSite === "same-origin" || secFetchSite === "none") {
        return await next()
      }
      if (_is_origin_in_allowlist(origin, allowedOrigins)) {
        return await next()
      }
      logger.warn(
        `[http][csrf] Blocked cross-site ${ctx.method} ${ctx.path} (Sec-Fetch-Site: ${secFetchSite}, Origin: ${origin || "none"})`
      )
      ctx.status = 403
      ctx.body = { ok: false, error: "Cross-site request blocked (CSRF)" }
      return
    }

    if (origin) {
      if (
        _is_origin_in_allowlist(origin, allowedOrigins) ||
        _is_same_origin_host(origin, ctx.host)
      ) {
        return await next()
      }
      logger.warn(
        `[http][csrf] Blocked cross-origin ${ctx.method} ${ctx.path} (Origin: ${origin}, Host: ${ctx.host})`
      )
      ctx.status = 403
      ctx.body = { ok: false, error: "Cross-origin request blocked (CSRF)" }
      return
    }

    await next()
  })
}

const init_headers_middleware = (app, http) => {
  const logger = app.context.miolo.logger

  // Configure proxy trust first so ctx.secure and ctx.host work accurately
  _if_options(http, "proxy", (options) => {
    // Ensure NGINX is setting headers as:
    // proxy_set_header Host $host;
    // proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    // proxy_set_header X-Forwarded-Proto $scheme;

    if (options === true) {
      app.proxy = true
      logger.debug(`[http] Setting Proxy to true`)
    } else {
      const [tpath, toptions] = _proxy_options(options)
      logger.debug(`[http] Setting Proxy for ${tpath} to ${toptions.target} `)

      app.use(koa_proxy(tpath, toptions))
    }
  })

  // Security headers
  _init_security_headers_middleware(app, http?.securityHeaders)

  // CORS
  _if_options(http, "cors", (options) => {
    if (options === "simple") {
      if (process.env.NODE_ENV === "production") {
        logger.warn(
          `[http] CORS is set to "simple" (Access-Control-Allow-Origin: *). Consider disabling or restricting origins in production.`
        )
      } else {
        logger.debug(`[http] Setting CORS the simple way`)
      }
      app.use(async (ctx, next) => {
        ctx.set("Access-Control-Allow-Origin", "*")
        if (process.env.NODE_ENV !== "production") {
          ctx.set("Access-Control-Expose-Headers", "SourceMap,X-SourceMap")
        }
        await next()
      })
    } else {
      const coptions = _cors_options(options)
      logger.debug(`[http] Setting CORS headers for ${JSON.stringify(coptions)}`)
      app.use(koa_cors(coptions))
    }
  })

  // Cross-site request forgery protection (Fetch Metadata / Origin verification)
  _init_csrf_middleware(app, http?.csrf, logger)
}

export { init_headers_middleware }
