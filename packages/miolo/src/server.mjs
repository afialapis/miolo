import Koa from "koa"
import { init_config } from "./config/index.mjs"
import { init_cron } from "./engines/cron/index.mjs"
import { init_http_server } from "./engines/http/index.mjs"
import { init_socket } from "./engines/socket/index.mjs"
import { init_basic_auth_middleware } from "./middleware/auth/basic.mjs"
import { init_guest_auth_middleware } from "./middleware/auth/guest.mjs"
import { init_passport_auth_middleware } from "./middleware/auth/passport/index.mjs"
import { init_context_middleware } from "./middleware/context/index.mjs"
import { init_extra_middlewares } from "./middleware/extra.mjs"
import { init_body_middleware } from "./middleware/http/body.mjs"
import { init_catcher_middleware } from "./middleware/http/catcher.mjs"
import {
  init_headers_middleware,
  init_outbound_proxy_middleware
} from "./middleware/http/headers.mjs"
import { init_rate_limit_middleware } from "./middleware/http/ratelimit.mjs"
import { init_request_middleware } from "./middleware/http/request.mjs"
import { init_route_catch_js_error } from "./middleware/routes/catch_js_error.mjs"
import { init_route_robots } from "./middleware/routes/robots.mjs"
import { init_router } from "./middleware/routes/router/index.mjs"
import { init_ssr_render_middleware } from "./middleware/ssr/ssr_render.mjs"
import { init_static_middleware } from "./middleware/static/index.mjs"

async function miolo(makeConfig, devInit = undefined, devRender = undefined) {
  const app = new Koa()

  // Init some pieces
  const config = init_config(makeConfig)

  const procTitle = process.env.MIOLO_NAME || config?.name
  if (procTitle) {
    process.title = procTitle
  }

  // attach to app some custom miolo methods
  init_context_middleware(app, config)

  // override koa's undocumented error handler early so all downstream errors are caught
  init_catcher_middleware(app)

  // Vite Dev Server
  if (devInit) {
    await devInit(app, config)
  }

  // Reverse-proxy trust, security headers, CORS, and CSRF
  init_headers_middleware(app, config.http)

  // Rate Limits & IP Blacklist (before body parsing so blocked IPs don't consume memory/CPU)
  const authRateLimitPaths =
    config.auth?.passport?.enabled === true
      ? [config.auth.passport.local_url_login || "/login"]
      : []
  init_rate_limit_middleware(app, config.http?.ratelimit, authRateLimitPaths)

  // Compress and body parser
  init_body_middleware(app, config.http?.body)

  // Serve static files
  init_static_middleware(app, config.http?.static)

  // Feed and log request
  init_request_middleware(app, config?.http?.request)

  // attach the default robots.txt
  init_route_robots(app)

  // auth middleware
  if (config.auth.guest.enabled === true) {
    init_guest_auth_middleware(app, config.auth.guest, config?.session)
  }

  if (config.auth.passport.enabled === true) {
    init_passport_auth_middleware(app, config.auth.passport, config?.session, config?.cache)
  }

  if (config.auth.basic.enabled === true) {
    init_basic_auth_middleware(app, config.auth.basic)
  }

  // Middleware for catching and logging JS errors (after auth so ctx.session is available)
  if (config.use_catcher) {
    const hasAuth =
      config.auth.passport.enabled === true ||
      config.auth.basic.enabled === true ||
      config.auth.guest.enabled === true
    init_route_catch_js_error(app, config.http.catcher_url, {
      ...(config.http?.catcher || {}),
      requireAuth: config.http?.catcher?.requireAuth ?? hasAuth
    })
  }

  // extra middlewares
  const extra_middlewares = config?.middlewares
  if (extra_middlewares) {
    init_extra_middlewares(app, extra_middlewares)
  }

  // Outbound HTTP proxy (if configured as { path, target }), mounted after security & auth layers
  init_outbound_proxy_middleware(app, config.http?.proxy)

  // Routes to /crud
  if (config?.routes) {
    init_router(app, config.routes)
  }

  // Middleware for HTML and SSR rendering
  await init_ssr_render_middleware(app, config, devRender)

  // Init cron (will not start jobs yet)
  init_cron(app, config?.cron)

  // Init http server
  init_http_server(app, config?.http)

  // Util callbacks
  app.start = async () => {
    // Init and reset db connection
    await app.context.miolo.db.init_connection()
    await app.context.miolo.cache.init()
    if (app?.initSessionStore) {
      await app.initSessionStore()
    }

    await app.http.start()
    if (app.context.miolo?.io) {
      app.context.miolo.io.attach(app.http.server)
    }
    await app.cron.start()

    if (
      process.env.NODE_ENV === "production" &&
      app.context.miolo?.emailer?.silent !== true &&
      config?.mail?.options?.host &&
      config.mail.options.host !== "mail.com"
    ) {
      app.context.miolo.emailer.verify(app.context.miolo.logger)
    }
  }

  app.stop = async () => {
    await app.context.miolo.db.drop_connections()
    await app.context.miolo.cache.close()
    if (app?.closeSessionStore) {
      await app.closeSessionStore()
    }
    await app.http.stop()
    await app.cron.stop()
    if (app?.vite) {
      app.vite.close()
    }
  }

  app.restart = async () => {
    await app.stop()
    await app.start()
  }

  // Socket.io
  init_socket(app, config?.socket)

  return app
}

export { miolo }
