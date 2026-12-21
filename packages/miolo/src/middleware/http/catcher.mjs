/**
 * Middleware for catching errors thrown in routes
 * @param ctx
 */

import util from "node:util"
import { message } from "statuses"
import { sanitize_log_str } from "../../engines/logger/redact.mjs"
import { get_client_ip } from "./ip.mjs"

const _ONLY_WARN = [401, 403]

const _PRESERVED_SECURITY_HEADERS = new Set([
  "x-content-type-options",
  "x-frame-options",
  "strict-transport-security",
  "referrer-policy",
  "permissions-policy",
  "x-dns-prefetch-control",
  "content-security-policy"
])

function init_catcher_middleware(app) {
  const logger = app.context.miolo.logger

  async function catcher_middleware(err) {
    // don't do anything if there is no error.
    // this allows you to pass `this.onerror`
    // to node-style callbacks.
    if (err == null) return

    // Ignore this error
    // Appearing since Koa 3.1 + koa-static 6.x + koa-send 7.x
    if (err.code === "ERR_STREAM_PREMATURE_CLOSE") return

    // When dealing with cross-globals a normal `instanceof` check doesn't work properly.
    // See https://github.com/koajs/koa/issues/1466
    // We can probably remove it once jest fixes https://github.com/facebook/jest/issues/2549.
    const isNativeError =
      Object.prototype.toString.call(err) === "[object Error]" || err instanceof Error
    if (!isNativeError) err = new Error(util.format("non-error thrown: %j", err))

    let headerSent = false
    if (this.headerSent || !this.writable) {
      headerSent = err.headerSent = true
    }

    // delegate
    this.app.emit("error", err, this)

    let statusCode = err.status || err.statusCode
    // default to 500
    if (typeof statusCode !== "number" || !message[statusCode]) statusCode = 500

    // Log the error depending on the status (use path without query string to avoid leaking tokens)
    const ip = get_client_ip(this)
    const safePath = sanitize_log_str(this.path || "/", 500)
    const safeMsg = sanitize_log_str(err.message || "", 500)
    if (_ONLY_WARN.indexOf(statusCode) >= 0 || safeMsg.indexOf("Premature close") >= 0) {
      logger.warn(`[${ip}] ${this.method} ${safePath} - ${statusCode}: ${safeMsg}`)
    } else {
      logger.error(`[${ip}] ${this.method} ${safePath} - ${statusCode}: ${safeMsg}`)
    }

    // nothing we can do here other
    // than delegate to the app-level
    // handler and log.
    if (headerSent) {
      return
    }

    const { res } = this

    // Unset non-security headers while preserving baseline security headers
    if (typeof res.getHeaderNames === "function") {
      res.getHeaderNames().forEach((name) => {
        if (!_PRESERVED_SECURITY_HEADERS.has(name.toLowerCase())) {
          res.removeHeader(name)
        }
      })
    } else {
      res._headers = {} // Node < 7.7
    }

    // Ensure nosniff is always set on error responses
    if (!res.getHeader?.("x-content-type-options")) {
      this.set("X-Content-Type-Options", "nosniff")
    }

    // then set those specified
    this.set(err.headers)

    // force text/plain
    this.type = "text"

    // respond
    const code = message[statusCode]
    const msg = err.expose ? err.message : code
    this.status = err.status = statusCode
    this.length = Buffer.byteLength(msg)
    res.end(msg)
  }

  app.context.onerror = catcher_middleware
}

export { init_catcher_middleware }
