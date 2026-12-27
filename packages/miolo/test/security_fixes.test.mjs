import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { bodyParser } from "@koa/bodyparser"
import Router from "@koa/router"
import Joi from "joi"
import Koa from "koa"
import passport from "koa-passport"
import { io as ioClient } from "socket.io-client"

import { validatePort } from "../bin/create/validation.mjs"
import { pidFileCreate, pidFilePathFor, pidFileRead, pidFileRemove } from "../bin/run/pid.mjs"
import stopServer from "../bin/run/stop.mjs"
import make_config_defaults from "../src/config/defaults.mjs"
import { is_unsafe_session_secret, resolve_session_secret } from "../src/config/secret.mjs"
import { ipsum_download_file, ipsum_set_ips } from "../src/engines/cron/ipsum.mjs"
import {
  EMAIL_QUEUE,
  email_queue_an_email,
  email_queue_handle_failure,
  email_queue_pop_pendings,
  email_queue_remove_ids
} from "../src/engines/emailer/queue.mjs"
import { geoip_localize_ip } from "../src/engines/geoip/index.mjs"
import buildErrorEmailBody from "../src/engines/logger/buildErrorEmailBody.mjs"
import {
  mask_secret_id,
  redact_sensitive,
  safe_stringify_redacted,
  sanitize_log_str
} from "../src/engines/logger/redact.mjs"
import Parser from "../src/engines/parser/Parser.mjs"
import { init_socket } from "../src/engines/socket/index.mjs"
import {
  miolo_crypt,
  miolo_db_make_filter,
  miolo_escape_ilike,
  miolo_schemas
} from "../src/index.mjs"
import { init_basic_auth_middleware } from "../src/middleware/auth/basic.mjs"
import { init_guest_auth_middleware } from "../src/middleware/auth/guest.mjs"
import {
  _sanitize_redirect_url,
  init_passport_auth_middleware
} from "../src/middleware/auth/passport/index.mjs"
import { init_session_cache_store } from "../src/middleware/auth/passport/session/store.mjs"
import { init_context_cache } from "../src/middleware/context/cache/index.mjs"
import { miolo_cacher_options_for_session } from "../src/middleware/context/cache/options.mjs"
import { is_scanner_probe_path } from "../src/middleware/http/autoban.mjs"
import { init_body_middleware } from "../src/middleware/http/body.mjs"
import { init_catcher_middleware } from "../src/middleware/http/catcher.mjs"
import { CUSTOM_BLACKLIST_IPS } from "../src/middleware/http/custom_blacklist.mjs"
import {
  init_headers_middleware,
  init_outbound_proxy_middleware
} from "../src/middleware/http/headers.mjs"
import { get_client_ip, normalize_ip } from "../src/middleware/http/ip.mjs"
import { init_rate_limit_middleware } from "../src/middleware/http/ratelimit.mjs"
import { init_request_middleware } from "../src/middleware/http/request.mjs"
import { init_route_catch_js_error } from "../src/middleware/routes/catch_js_error.mjs"
import attachCrudRoutes from "../src/middleware/routes/router/crud/attachCrudRoutes.mjs"
import { init_router } from "../src/middleware/routes/router/index.mjs"
import attachQueriesRoutes from "../src/middleware/routes/router/queries/attachQueriesRoutes.mjs"
import { query_string_to_json } from "../src/middleware/routes/router/utils.mjs"
import { ssr_context_builder_make } from "../src/middleware/ssr/context.mjs"
import { ssr_html_renderer_make } from "../src/middleware/ssr/html.mjs"
import { init_ssr_render_middleware } from "../src/middleware/ssr/ssr_render.mjs"
import { init_static_middleware } from "../src/middleware/static/index.mjs"

const makeLogger = () => {
  const logs = { silly: [], debug: [], verbose: [], info: [], warn: [], error: [] }
  return {
    logs,
    silly: (m) => logs.silly.push(String(m)),
    debug: (m) => logs.debug.push(String(m)),
    verbose: (m) => logs.verbose.push(String(m)),
    info: (m) => logs.info.push(String(m)),
    warn: (m) => logs.warn.push(String(m)),
    error: (m) => logs.error.push(String(m))
  }
}

test("security fixes: SSR context escaping and CRUD distinct validation", async (suite) => {
  await suite.test("SSR HTML escapes dangerous characters in window.__CONTEXT", async () => {
    const logger = makeLogger()
    const renderer = await ssr_html_renderer_make({}, { server: "false" }, "", "./build/cli/app.js")

    const ctx = { miolo: { logger } }
    const maliciousContext = {
      user: { name: "</script><img src=x>" },
      ssr_data: {
        note: "a & b > c < d $& $` $' \u2028\u2029"
      }
    }

    const html = await renderer(ctx, maliciousContext)

    assert.ok(!html.includes("</script><img"), "raw closing script tag must not appear in HTML")
    assert.ok(html.includes("\\u003c/script\\u003e\\u003cimg"))
    assert.ok(html.includes("\\u0026"))
    assert.ok(html.includes("\\u003e"))
    assert.ok(html.includes("\\u2028"))
    assert.ok(html.includes("\\u2029"))
    // Ensure String.prototype.replace special patterns ($&, $`, $') did not corrupt </head>
    assert.strictEqual(html.match(/<\/head>/gi)?.length, 1)

    // Ensure undefined context does not crash
    const emptyHtml = await renderer(ctx, undefined)
    assert.ok(emptyHtml.includes("window.__CONTEXT = {}"))
  })

  await suite.test(
    "CRUD /distinct allows only valid model columns and rejects invalid input",
    async () => {
      const logger = makeLogger()
      const router = new Router()

      attachCrudRoutes(
        router,
        [
          {
            prefix: "/crud",
            routes: [
              {
                name: "todo",
                url: "todo",
                mode: "r",
                auth: { require: false },
                useUserFields: { use: false, fieldNames: {} }
              }
            ]
          }
        ],
        logger
      )

      const layer = router.stack.find((l) => l.path === "/crud/todo/distinct")
      assert.ok(layer, "/crud/todo/distinct route should be registered")

      const invokeDistinct = async (queryString) => {
        let distinctCalledWith = null
        let definitionLoaded = false

        const fakeModel = {
          definition: undefined,
          get fields() {
            return this.definition ? Object.keys(this.definition) : []
          },
          async loadDefinition() {
            definitionLoaded = true
            this.definition = { id: {}, description: {}, done: {} }
          },
          async distinct(field, filter, options) {
            distinctCalledWith = { field, filter, options }
            return ["Buy milk"]
          }
        }

        const ctx = {
          request: { url: `/crud/todo/distinct${queryString}` },
          miolo: {
            logger,
            db: {
              get_model: async () => fakeModel
            }
          },
          status: 200,
          body: undefined
        }

        await layer.stack[0](ctx)
        return { ctx, distinctCalledWith, definitionLoaded }
      }

      // 1. Valid column name passes
      const okRes = await invokeDistinct("?distinct_field=description&done=false")
      assert.strictEqual(okRes.definitionLoaded, true)
      assert.strictEqual(okRes.ctx.status, 200)
      assert.deepStrictEqual(okRes.ctx.body, { ok: true, data: ["Buy milk"] })
      assert.deepStrictEqual(okRes.distinctCalledWith, {
        field: "description",
        filter: { done: false },
        options: { transaction: undefined }
      })

      // 2. Non-existent column is rejected
      const unknownCol = await invokeDistinct("?distinct_field=password")
      assert.strictEqual(unknownCol.ctx.status, 400)
      assert.deepStrictEqual(unknownCol.ctx.body, { ok: false, error: "Invalid distinct_field" })
      assert.strictEqual(unknownCol.distinctCalledWith, null)

      // 3. SQL expression / special characters are rejected before hitting model.distinct
      const injected = await invokeDistinct(
        `?distinct_field=${encodeURIComponent("description FROM account; --")}`
      )
      assert.strictEqual(injected.ctx.status, 400)
      assert.deepStrictEqual(injected.ctx.body, { ok: false, error: "Invalid distinct_field" })
      assert.strictEqual(injected.distinctCalledWith, null)

      // 4. Missing distinct_field is rejected
      const missing = await invokeDistinct("")
      assert.strictEqual(missing.ctx.status, 400)
      assert.deepStrictEqual(missing.ctx.body, { ok: false, error: "Invalid distinct_field" })
      assert.strictEqual(missing.distinctCalledWith, null)

      // 5. Numeric / non-string distinct_field is rejected
      const numeric = await invokeDistinct("?distinct_field=123")
      assert.strictEqual(numeric.ctx.status, 400)
      assert.deepStrictEqual(numeric.ctx.body, { ok: false, error: "Invalid distinct_field" })
      assert.strictEqual(numeric.distinctCalledWith, null)
    }
  )

  await suite.test(
    "Passport middleware registers once per app, isolates concurrent ctx, and handles async rejections",
    async (t) => {
      const logger = makeLogger()
      const app = new Koa()
      app.context.miolo = { logger }
      app.use(bodyParser())

      const users = {
        alice: { id: 1, username: "alice" },
        bob: { id: 2, username: "bob" }
      }
      const usersById = {
        1: users.alice,
        2: users.bob
      }

      const seenAuthCtxReqIds = {}
      const seenDeserializeCalls = []
      const seenSerializeReqIds = []

      init_passport_auth_middleware(
        app,
        {
          get_user_id: async (user, ctx) => {
            seenSerializeReqIds.push(ctx?.headers?.["x-req-id"])
            return user?.id
          },
          find_user_by_id: async (id, ctx) => {
            seenDeserializeCalls.push({ id, reqId: ctx?.headers?.["x-req-id"] })
            if (id === 999) {
              throw new Error("DB error during deserialize")
            }
            return usersById[id]
          },
          local_auth_user: async (username, password, ctx) => {
            if (username === "boom") {
              throw new Error("DB error during auth")
            }
            // Delay alice so bob finishes concurrently in the middle of alice's login
            if (username === "alice") {
              await new Promise((r) => setTimeout(r, 40))
            }
            seenAuthCtxReqIds[username] = ctx?.headers?.["x-req-id"]
            if (users[username] && password === "secret") {
              return [users[username], undefined]
            }
            return [undefined, "Invalid credentials"]
          }
        },
        {
          secret: "test-session-secret-0123456789abcdef",
          options: {
            key: "test.sess",
            secure: false,
            sameSite: "lax"
          }
        },
        {
          default: { type: "memory", version: 1, clean: false },
          session: { namespace: "test-passport-sess", ttl: 60000 }
        }
      )

      app.use((ctx) => {
        if (ctx.path === "/whoami") {
          ctx.body = {
            authenticated: ctx.session?.authenticated === true,
            user: ctx.session?.user,
            reqId: ctx.headers["x-req-id"]
          }
        }
      })

      await app.initSessionStore()
      const server = http.createServer(app.callback())
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
      const { port } = server.address()
      const baseUrl = `http://127.0.0.1:${port}`

      t.after(async () => {
        await new Promise((resolve) => server.close(resolve))
        await app.closeSessionStore()
      })

      const extractCookieHeader = (resp) => {
        const setCookies = resp.headers.getSetCookie?.() || []
        return setCookies.map((c) => c.split(";")[0]).join("; ")
      }

      // 1. Concurrent logins must keep their own ctx and return their own users/sessions
      const [aliceRes, bobRes] = await Promise.all([
        fetch(`${baseUrl}/login`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-req-id": "req-alice-login" },
          body: JSON.stringify({ username: "alice", password: "secret" })
        }),
        fetch(`${baseUrl}/login`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-req-id": "req-bob-login" },
          body: JSON.stringify({ username: "bob", password: "secret" })
        })
      ])

      const aliceJson = await aliceRes.json()
      const bobJson = await bobRes.json()
      const aliceCookie = extractCookieHeader(aliceRes)
      const bobCookie = extractCookieHeader(bobRes)

      assert.strictEqual(aliceRes.status, 200)
      assert.strictEqual(bobRes.status, 200)
      assert.strictEqual(aliceJson.data.user.username, "alice")
      assert.strictEqual(bobJson.data.user.username, "bob")
      assert.strictEqual(seenAuthCtxReqIds.alice, "req-alice-login")
      assert.strictEqual(seenAuthCtxReqIds.bob, "req-bob-login")
      assert.ok(seenSerializeReqIds.includes("req-alice-login"))
      assert.ok(seenSerializeReqIds.includes("req-bob-login"))

      // 2. Subsequent authenticated requests pass each request's OWN ctx to find_user_by_id
      const whoAlice = await fetch(`${baseUrl}/whoami`, {
        headers: { cookie: aliceCookie, "x-req-id": "req-alice-me" }
      }).then((r) => r.json())
      const whoBob = await fetch(`${baseUrl}/whoami`, {
        headers: { cookie: bobCookie, "x-req-id": "req-bob-me" }
      }).then((r) => r.json())

      assert.strictEqual(whoAlice.user.username, "alice")
      assert.strictEqual(whoBob.user.username, "bob")
      assert.deepStrictEqual(seenDeserializeCalls, [
        { id: 1, reqId: "req-alice-me" },
        { id: 2, reqId: "req-bob-me" }
      ])

      // 3. Deleted user triggers deserializeUser ONCE (no N-times amplification across historical requests)
      delete usersById[2]
      seenDeserializeCalls.length = 0
      const staleBob = await fetch(`${baseUrl}/whoami`, {
        headers: { cookie: bobCookie, "x-req-id": "req-bob-stale" }
      }).then((r) => r.json())
      assert.strictEqual(staleBob.authenticated, false)
      assert.strictEqual(seenDeserializeCalls.length, 1)
      assert.deepStrictEqual(seenDeserializeCalls[0], { id: 2, reqId: "req-bob-stale" })

      // 4. Async rejection in local_auth_user returns 401 cleanly (no unhandled rejection)
      const boomRes = await fetch(`${baseUrl}/login`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-req-id": "req-boom" },
        body: JSON.stringify({ username: "boom", password: "secret" })
      })
      assert.strictEqual(boomRes.status, 401)
      const boomJson = await boomRes.json()
      assert.strictEqual(boomJson.ok, false)

      // 5. Global koa-passport singleton was not polluted at all
      assert.strictEqual(passport._serializers.length, 0)
      assert.strictEqual(passport._deserializers.length, 0)
    }
  )

  await suite.test(
    "CRUD and Queries auth errors propagate HTTP status codes, before returns 403, and read-only blocks non-GET methods",
    async (t) => {
      const logger = makeLogger()
      const app = new Koa()
      let getModelCalled = false

      app.context.miolo = {
        logger,
        db: {
          get_model: async (name) => {
            getModelCalled = true
            return {
              read: async () => {
                if (name === "broken") {
                  throw new Error("DB connection lost")
                }
                return [{ id: 1 }]
              }
            }
          }
        }
      }

      init_catcher_middleware(app)

      const router = new Router()

      attachCrudRoutes(
        router,
        [
          {
            prefix: "/crud",
            routes: [
              {
                name: "err_table",
                url: "err_table",
                mode: "r",
                auth: { require: true, action: "error", error_code: 401 },
                useUserFields: { use: false, fieldNames: {} }
              },
              {
                name: "redir_table",
                url: "redir_table",
                mode: "r",
                auth: { require: true, action: "redirect", redirect_url: "/login" },
                useUserFields: { use: false, fieldNames: {} }
              },
              {
                name: "noact_table",
                url: "noact_table",
                mode: "r",
                auth: { require: true },
                useUserFields: { use: false, fieldNames: {} }
              },
              {
                name: "forbid_table",
                url: "forbid_table",
                mode: "r",
                auth: { require: false },
                before: async () => false,
                useUserFields: { use: false, fieldNames: {} }
              },
              {
                name: "broken",
                url: "broken",
                mode: "r",
                auth: { require: false },
                useUserFields: { use: false, fieldNames: {} }
              }
            ]
          }
        ],
        logger
      )

      attachQueriesRoutes(
        router,
        [
          {
            prefix: "/api",
            routes: [
              {
                url: "secret",
                method: "GET",
                auth: { require: true, action: "error", error_code: 401 },
                callback: async () => ({ ok: true, data: { secret: 1 } })
              },
              {
                url: "ro-get",
                method: "GET",
                auth: { require: "read-only", action: "error", error_code: 401 },
                callback: async () => ({ ok: true, data: { ok: 1 } })
              },
              {
                url: "ro-put",
                method: "PUT",
                auth: { require: "read-only", action: "error", error_code: 401 },
                callback: async () => ({ ok: true, data: { ok: 1 } })
              },
              {
                url: "ro-del",
                method: "DELETE",
                auth: { require: "read-only", action: "error", error_code: 401 },
                callback: async () => ({ ok: true, data: { ok: 1 } })
              },
              {
                url: "ro-post-lower",
                method: "post",
                auth: { require: "read-only", action: "error", error_code: 401 },
                callback: async () => ({ ok: true, data: { ok: 1 } })
              },
              {
                url: "denied",
                method: "POST",
                auth: { require: false },
                before: async () => [false, "Forbidden resource"],
                callback: async () => ({ ok: true })
              }
            ]
          }
        ],
        logger
      )

      app.use(router.routes())

      const server = http.createServer(app.callback())
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
      const { port } = server.address()
      const baseUrl = `http://127.0.0.1:${port}`

      t.after(async () => {
        await new Promise((resolve) => server.close(resolve))
      })

      // 1. CRUD action="error" must return 401 and NOT hit DB
      getModelCalled = false
      const crudErr = await fetch(`${baseUrl}/crud/err_table/read`)
      assert.strictEqual(crudErr.status, 401)
      assert.strictEqual(getModelCalled, false)

      // 2. CRUD action="redirect" must return 302 to /login
      const crudRedir = await fetch(`${baseUrl}/crud/redir_table/read`, { redirect: "manual" })
      assert.strictEqual(crudRedir.status, 302)
      assert.strictEqual(crudRedir.headers.get("location"), "/login")

      // 3. CRUD missing action must still return 401 JSON
      const crudNoAct = await fetch(`${baseUrl}/crud/noact_table/read`)
      assert.strictEqual(crudNoAct.status, 401)
      assert.deepStrictEqual(await crudNoAct.json(), { ok: false, error: "Unauthorized" })

      // 4. CRUD before=false must return 403
      const crudForbid = await fetch(`${baseUrl}/crud/forbid_table/read`)
      assert.strictEqual(crudForbid.status, 403)
      assert.deepStrictEqual(await crudForbid.json(), { ok: false, error: "Not allowed" })

      // 5. CRUD unexpected error must return 500 with ok: false (never ok: true)
      const crudBroken = await fetch(`${baseUrl}/crud/broken/read`)
      assert.strictEqual(crudBroken.status, 500)
      assert.deepStrictEqual(await crudBroken.json(), {
        ok: false,
        error: "Internal Server Error"
      })

      // 6. Queries action="error" must return 401 (not 200)
      const qErr = await fetch(`${baseUrl}/api/secret`)
      assert.strictEqual(qErr.status, 401)

      // 7. Queries read-only allows GET, blocks PUT / DELETE / lowercase post
      const qRoGet = await fetch(`${baseUrl}/api/ro-get`)
      assert.strictEqual(qRoGet.status, 200)

      const qRoPut = await fetch(`${baseUrl}/api/ro-put`, { method: "PUT" })
      assert.strictEqual(qRoPut.status, 401)

      const qRoDel = await fetch(`${baseUrl}/api/ro-del`, { method: "DELETE" })
      assert.strictEqual(qRoDel.status, 401)

      const qRoPostLower = await fetch(`${baseUrl}/api/ro-post-lower`, { method: "POST" })
      assert.strictEqual(qRoPostLower.status, 401)

      // 8. Queries before=false returns 403 with custom message
      const qDenied = await fetch(`${baseUrl}/api/denied`, { method: "POST" })
      assert.strictEqual(qDenied.status, 403)
      assert.deepStrictEqual(await qDenied.json(), {
        ok: false,
        error: "Forbidden resource"
      })
    }
  )

  await suite.test(
    "Google OAuth uses single-use cryptographic state nonce and blocks Open Redirect / Login CSRF",
    async (t) => {
      const logger = makeLogger()
      const app = new Koa()
      app.context.miolo = { logger }

      init_passport_auth_middleware(
        app,
        {
          find_user_by_id: async () => undefined,
          google_client_id: "test-client-id",
          google_client_secret: "test-client-secret",
          google_url_login: "/auth/google",
          google_url_callback: "/auth/google/callback",
          google_auth_user: async () => [{ id: 1, username: "guser" }, undefined]
        },
        {
          secret: "test-session-secret-0123456789abcdef",
          options: {
            key: "test.oauth.sess",
            secure: false,
            sameSite: "lax"
          }
        },
        {
          default: { type: "memory", version: 1, clean: false },
          session: { namespace: "test-oauth-sess", ttl: 60000 }
        }
      )

      await app.initSessionStore()
      const server = http.createServer(app.callback())
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
      const { port } = server.address()
      const baseUrl = `http://127.0.0.1:${port}`

      t.after(async () => {
        await new Promise((resolve) => server.close(resolve))
        await app.closeSessionStore()
      })

      const extractCookieHeader = (resp) => {
        const setCookies = resp.headers.getSetCookie?.() || []
        return setCookies.map((c) => c.split(";")[0]).join("; ")
      }

      // 1. Open redirect attempts must NOT be placed into OAuth state and must be sanitized to "/"
      for (const badRedirect of [
        "https://evil.com/phish",
        "//evil.com/phish",
        "/\\evil.com",
        "javascript:alert(1)"
      ]) {
        const res = await fetch(
          `${baseUrl}/auth/google?redirect=${encodeURIComponent(badRedirect)}`,
          { redirect: "manual" }
        )
        assert.strictEqual(res.status, 302)
        const location = new URL(res.headers.get("location"))
        const state = location.searchParams.get("state")
        assert.match(state, /^[0-9a-f]{64}$/, "state must be a 64-hex random nonce")
        assert.notStrictEqual(state, badRedirect)

        // Check stored session redirect is sanitized to "/"
        const cookieHeader = extractCookieHeader(res)
        const sessCookie = cookieHeader
          .split("; ")
          .find((c) => c.startsWith("test.oauth.sess="))
          ?.split("=")[1]
        assert.ok(sessCookie, "session cookie must be set on /auth/google")
        const storedSess = await app.context.miolo.session.store.get(sessCookie, undefined, {})
        assert.strictEqual(storedSess.oauth_google_state, state)
        assert.strictEqual(storedSess.oauth_google_redirect, "/")
      }

      // 2. Valid relative redirect is preserved in session while state remains random nonce
      const loginRes = await fetch(
        `${baseUrl}/auth/google?redirect=${encodeURIComponent("/dashboard?tab=1")}`,
        { redirect: "manual" }
      )
      assert.strictEqual(loginRes.status, 302)
      const googleLoc = new URL(loginRes.headers.get("location"))
      const validState = googleLoc.searchParams.get("state")
      const cookieHeader = extractCookieHeader(loginRes)
      const sessKey = cookieHeader
        .split("; ")
        .find((c) => c.startsWith("test.oauth.sess="))
        ?.split("=")[1]
      const storedSess = await app.context.miolo.session.store.get(sessKey, undefined, {})
      assert.strictEqual(storedSess.oauth_google_redirect, "/dashboard?tab=1")
      assert.strictEqual(storedSess.oauth_google_state, validState)

      // 3. Callback without session / forged state is rejected with 403 (blocks Login CSRF & Open Redirect)
      const forgedCb = await fetch(
        `${baseUrl}/auth/google/callback?state=${encodeURIComponent("https://evil.com")}`,
        { redirect: "manual" }
      )
      assert.strictEqual(forgedCb.status, 403)
      assert.deepStrictEqual(await forgedCb.json(), { ok: false, error: "Invalid OAuth state" })

      // 4. Callback with valid state passes state validation, and replay of same state returns 403
      const validCb = await fetch(
        `${baseUrl}/auth/google/callback?state=${encodeURIComponent(validState)}`,
        { headers: { cookie: cookieHeader }, redirect: "manual" }
      )
      assert.notStrictEqual(validCb.status, 403, "valid single-use state should pass check")

      const replayCb = await fetch(
        `${baseUrl}/auth/google/callback?state=${encodeURIComponent(validState)}`,
        { headers: { cookie: cookieHeader }, redirect: "manual" }
      )
      assert.strictEqual(replayCb.status, 403, "replayed OAuth state must be rejected")
      assert.deepStrictEqual(await replayCb.json(), { ok: false, error: "Invalid OAuth state" })
    }
  )

  await suite.test(
    "Passport destroys session completely on POST logout (even with redirect), rejects GET logout, and prevents session fixation",
    async (t) => {
      const logger = makeLogger()
      const app = new Koa()
      app.context.miolo = { logger }
      app.use(bodyParser())

      init_passport_auth_middleware(
        app,
        {
          find_user_by_id: async (id) => (id === 1 ? { id: 1, username: "alice" } : undefined),
          local_auth_user: async (username, password) =>
            username === "alice" && password === "secret"
              ? [{ id: 1, username: "alice" }, undefined]
              : [undefined, "Invalid"],
          local_url_logout_redirect: "/"
        },
        {
          secret: "test-session-secret-0123456789abcdef",
          options: {
            key: "test.logout.sess",
            secure: false,
            sameSite: "lax"
          }
        },
        {
          default: { type: "memory", version: 1, clean: false },
          session: { namespace: "test-logout-sess", ttl: 60000 }
        }
      )

      app.use((ctx) => {
        if (ctx.path === "/seed-preauth") {
          ctx.session.preAuth = "attacker-value"
          ctx.body = { ok: true }
        } else if (ctx.path === "/whoami") {
          ctx.body = {
            authenticated: ctx.session?.authenticated === true,
            isAuthenticated: typeof ctx.isAuthenticated === "function" && ctx.isAuthenticated(),
            user: ctx.session?.user,
            preAuth: ctx.session?.preAuth
          }
        }
      })

      await app.initSessionStore()
      const server = http.createServer(app.callback())
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
      const { port } = server.address()
      const baseUrl = `http://127.0.0.1:${port}`

      t.after(async () => {
        await new Promise((resolve) => server.close(resolve))
        await app.closeSessionStore()
      })

      const extractCookieMap = (resp) => {
        const map = new Map()
        for (const raw of resp.headers.getSetCookie?.() || []) {
          const [pair] = raw.split(";")
          const eq = pair.indexOf("=")
          if (eq > 0) {
            map.set(pair.slice(0, eq), pair.slice(eq + 1))
          }
        }
        return map
      }
      const toCookieHeader = (map) =>
        Array.from(map.entries())
          .map(([k, v]) => `${k}=${v}`)
          .join("; ")

      // 1. Seed a pre-auth session (simulating session fixation attempt)
      const seedRes = await fetch(`${baseUrl}/seed-preauth`)
      const preAuthCookies = extractCookieMap(seedRes)
      const preAuthKey = preAuthCookies.get("test.logout.sess")
      assert.ok(preAuthKey, "pre-auth session key should exist")

      // 2. Login using the pre-auth session cookie -> session ID must rotate and wipe preAuth
      const loginRes = await fetch(`${baseUrl}/login`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: toCookieHeader(preAuthCookies)
        },
        body: JSON.stringify({ username: "alice", password: "secret" })
      })
      assert.strictEqual(loginRes.status, 200)
      const loginCookies = extractCookieMap(loginRes)
      const loginKey = loginCookies.get("test.logout.sess")
      assert.ok(loginKey, "new session key should be issued on login")
      assert.notStrictEqual(loginKey, preAuthKey, "session ID must rotate on login")

      // Old pre-auth session must be destroyed in store and unauthenticated if replayed
      const oldStoreEntry = await app.context.miolo.session.store.get(preAuthKey, undefined, {})
      assert.strictEqual(oldStoreEntry, undefined)

      // New session is authenticated and has no leftover preAuth key
      const whoAfterLogin = await fetch(`${baseUrl}/whoami`, {
        headers: { cookie: toCookieHeader(loginCookies) }
      }).then((r) => r.json())
      assert.strictEqual(whoAfterLogin.authenticated, true)
      assert.strictEqual(whoAfterLogin.isAuthenticated, true)
      assert.strictEqual(whoAfterLogin.preAuth, undefined)

      // 3. GET /logout must NOT log the user out (Logout CSRF protection)
      const getLogoutRes = await fetch(`${baseUrl}/logout`, {
        method: "GET",
        headers: { cookie: toCookieHeader(loginCookies) },
        redirect: "manual"
      })
      assert.strictEqual(getLogoutRes.status, 404)

      const stillAuthed = await fetch(`${baseUrl}/whoami`, {
        headers: { cookie: toCookieHeader(loginCookies) }
      }).then((r) => r.json())
      assert.strictEqual(stillAuthed.authenticated, true)

      // 4. POST /logout with local_url_logout_redirect="/" must redirect AND destroy session
      const postLogoutRes = await fetch(`${baseUrl}/logout`, {
        method: "POST",
        headers: { cookie: toCookieHeader(loginCookies) },
        redirect: "manual"
      })
      assert.strictEqual(postLogoutRes.status, 302)
      assert.strictEqual(postLogoutRes.headers.get("location"), "/")

      // Session must be gone from store
      const loggedOutStoreEntry = await app.context.miolo.session.store.get(loginKey, undefined, {})
      assert.strictEqual(loggedOutStoreEntry, undefined)

      // Replaying old session cookie must NOT authenticate or deserialize user
      const whoAfterLogout = await fetch(`${baseUrl}/whoami`, {
        headers: { cookie: toCookieHeader(loginCookies) }
      }).then((r) => r.json())
      assert.strictEqual(whoAfterLogout.authenticated, false)
      assert.strictEqual(whoAfterLogout.isAuthenticated, false)
      assert.strictEqual(whoAfterLogout.user, undefined)
    }
  )

  await suite.test(
    "Socket.IO enforces signed session auth, blocks cross-origin CSWSH, and validates SSR events",
    async (t) => {
      const logger = makeLogger()
      const app = new Koa()
      const cacheConfig = {
        default: { type: "memory", version: 1, clean: false },
        session: { namespace: "test-sock-sess", ttl: 60000 }
      }
      const cache = init_context_cache({ cache: cacheConfig }, logger)
      await cache.init()
      await cache.set_cache_version("ssr", "todos", 4242)

      app.context.miolo = { logger, cache }
      app.use(bodyParser())

      init_passport_auth_middleware(
        app,
        {
          find_user_by_id: async (id) => (id === 7 ? { id: 7, username: "alice" } : undefined),
          local_auth_user: async (username, password) =>
            username === "alice" && password === "secret"
              ? [{ id: 7, username: "alice" }, undefined]
              : [undefined, "Invalid"]
        },
        {
          secret: "test-socket-secret-0123456789abcdef",
          options: {
            key: "test.sock.sess",
            secure: false,
            sameSite: "lax"
          }
        },
        cacheConfig
      )

      await app.initSessionStore()

      const server = http.createServer(app.callback())
      app.http = { server }
      init_socket(app, {
        enabled: true,
        userRooms: true,
        ssr: {
          enabled: true,
          namespace: "ssr",
          maxRoomsPerSocket: 2
        }
      })
      const io = app.context.miolo.io

      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
      const { port } = server.address()
      const baseUrl = `http://127.0.0.1:${port}`

      t.after(async () => {
        await io.close()
        await new Promise((resolve) => server.close(resolve))
        await app.closeSessionStore()
        await cache.close()
      })

      const connectSocket = (extraHeaders = {}) =>
        new Promise((resolve) => {
          const client = ioClient(baseUrl, {
            transports: ["websocket"],
            reconnection: false,
            extraHeaders
          })
          client.once("connect", () => resolve({ ok: true, client }))
          client.once("connect_error", (err) => {
            client.close()
            resolve({ ok: false, error: err.message })
          })
        })

      // 1. Unauthenticated connection is rejected
      const unauth = await connectSocket()
      assert.strictEqual(unauth.ok, false)
      assert.strictEqual(unauth.error, "Unauthorized")

      // Login to get a real signed session cookie
      const loginRes = await fetch(`${baseUrl}/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: "alice", password: "secret" })
      })
      assert.strictEqual(loginRes.status, 200)
      const setCookies = loginRes.headers.getSetCookie?.() || []
      const cookieHeader = setCookies.map((c) => c.split(";")[0]).join("; ")
      const rawSessPair = setCookies
        .map((c) => c.split(";")[0])
        .find((c) => c.startsWith("test.sock.sess="))

      // 2. Unsigned / tampered session cookie (without valid .sig) is rejected
      const tampered = await connectSocket({
        cookie: `${rawSessPair}; test.sock.sess.sig=invalid_signature`
      })
      assert.strictEqual(tampered.ok, false)
      assert.strictEqual(tampered.error, "Unauthorized")

      // 3. Disallowed cross-origin (CSWSH) is rejected even with valid session cookie
      const crossOrigin = await connectSocket({
        cookie: cookieHeader,
        origin: "https://evil.example"
      })
      assert.strictEqual(crossOrigin.ok, false)

      // 4. Valid authenticated cookie + same-origin connects and joins user_7 room
      const authed = await connectSocket({
        cookie: cookieHeader,
        origin: baseUrl
      })
      assert.strictEqual(authed.ok, true, `expected auth socket to connect, got ${authed.error}`)

      try {
        const serverSocket = io.sockets.sockets.get(authed.client.id)
        assert.ok(serverSocket)
        assert.strictEqual(serverSocket.mioloUser, 7)
        assert.ok(serverSocket.rooms.has("user_7"))

        // 5. SSR subscribe validates names and enforces maxRoomsPerSocket (2)
        authed.client.emit("ssr-subscribe", "todos")
        authed.client.emit("ssr-subscribe", "club:1")
        authed.client.emit("ssr-subscribe", "third_over_limit")
        authed.client.emit("ssr-subscribe", "../bad room name")
        authed.client.emit("ssr-subscribe", { evil: true })
        await new Promise((r) => setTimeout(r, 30))

        assert.ok(serverSocket.rooms.has("ssr:todos"))
        assert.ok(serverSocket.rooms.has("ssr:club:1"))
        assert.ok(!serverSocket.rooms.has("ssr:third_over_limit"))
        assert.ok(!serverSocket.rooms.has("ssr:../bad room name"))

        // 6. ssr-versions works for authenticated socket
        const versions = await new Promise((resolve) => {
          authed.client.once("ssr-versions", resolve)
          authed.client.emit("ssr-versions", ["todos"])
        })
        assert.deepStrictEqual(versions, { todos: 4242 })
      } finally {
        authed.client.close()
      }
    }
  )

  await suite.test(
    "/sys/jserror enforces auth, rate limit, payload validation, truncation, and log sanitization",
    async (t) => {
      const logger = makeLogger()
      const app = new Koa()
      app.context.miolo = { logger }
      app.use(bodyParser())

      // Simulate auth via header for test
      app.use(async (ctx, next) => {
        ctx.session = { authenticated: ctx.headers["x-test-auth"] === "1" }
        await next()
      })

      init_route_catch_js_error(app, "/sys/jserror", {
        requireAuth: true,
        max: 2,
        duration: 60000
      })

      const server = http.createServer(app.callback())
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
      const { port } = server.address()
      const baseUrl = `http://127.0.0.1:${port}`

      t.after(async () => {
        await new Promise((resolve) => server.close(resolve))
      })

      // 1. Unauthenticated request returns 401 without logging error
      const unauthRes = await fetch(`${baseUrl}/sys/jserror`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ error: { msg: "boom" }, path: "/a", agent: "ua" })
      })
      assert.strictEqual(unauthRes.status, 401)
      assert.strictEqual(logger.logs.error.length, 0)

      // 2. Empty / malformed body returns 400 (no TypeError crash, no logger.error)
      const emptyRes = await fetch(`${baseUrl}/sys/jserror`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-test-auth": "1" },
        body: JSON.stringify({})
      })
      assert.strictEqual(emptyRes.status, 400)
      assert.strictEqual(logger.logs.error.length, 0)

      // 3. Valid payload sanitizes CR/LF, ANSI escapes, and truncates long fields
      const longMsg = `${"A".repeat(600)}\r\n[FAKE LOG]\x1b[31mRED\x1b[0m`
      const okRes = await fetch(`${baseUrl}/sys/jserror`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-test-auth": "1" },
        body: JSON.stringify({
          error: {
            msg: longMsg,
            file: "app.js\nInjectedLine",
            line: 42,
            col: "not-a-number",
            error: "detail\r\nfake"
          },
          path: "/home\r\nFAKE",
          agent: "Browser\x1b[32mGreen"
        })
      })
      assert.strictEqual(okRes.status, 200)
      assert.strictEqual(logger.logs.error.length, 1)
      const logged = logger.logs.error[0]
      assert.ok(!logged.includes("\r"), "CR must be stripped")
      assert.ok(!logged.includes("\x1b[31m"), "ANSI escape must be stripped")
      assert.ok(!logged.includes("\nInjectedLine"), "injected newline in file must be flattened")
      assert.ok(!logged.includes("A".repeat(550)), "long msg must be truncated")
      assert.ok(logged.includes("Line  => 42"))
      assert.ok(logged.includes("Col   => ?"))

      // 4. Rate limit exceeded (max=2 per IP: emptyRes + okRes already consumed 2) -> 429
      const limitedRes = await fetch(`${baseUrl}/sys/jserror`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-test-auth": "1" },
        body: JSON.stringify({ error: { msg: "flood" }, path: "/a", agent: "ua" })
      })
      assert.strictEqual(limitedRes.status, 429)
      assert.strictEqual(logger.logs.error.length, 1)
    }
  )

  await suite.test(
    "Rate limit, IP resolution, live IPsum Set reload, and login brute-force limiter",
    async (t) => {
      // 1. IP normalization & spoofing resistance
      assert.strictEqual(normalize_ip("::1"), "127.0.0.1")
      assert.strictEqual(normalize_ip("::ffff:192.0.2.5"), "192.0.2.5")
      assert.strictEqual(normalize_ip("2001:db8::1"), "2001:db8::1")
      assert.strictEqual(normalize_ip("not-an-ip"), undefined)

      // No trailing whitespace in custom blacklist
      assert.ok(CUSTOM_BLACKLIST_IPS.every((ip) => ip === ip.trim()))

      // With app.proxy = false, x-real-ip / x-orig-ip MUST be ignored
      const spoofedCtx = {
        app: { proxy: false },
        ip: "::ffff:198.51.100.10",
        ips: [],
        headers: { "x-real-ip": "1.2.3.4", "x-orig-ip": "5.6.7.8" }
      }
      assert.strictEqual(get_client_ip(spoofedCtx), "198.51.100.10")

      // With app.proxy = true and maxIpsCount = 0 (unset), rightmost hop is trusted (anti-spoofing)
      const proxiedSingleHopCtx = {
        app: { proxy: true },
        ip: "127.0.0.1",
        ips: ["1.2.3.4", "203.0.113.9"],
        headers: { "x-real-ip": "9.9.9.9" }
      }
      assert.strictEqual(get_client_ip(proxiedSingleHopCtx), "203.0.113.9")

      // With app.proxy = true and maxIpsCount = 2, Koa already sliced ctx.ips to 2 trusted hops
      const proxiedTwoHopCtx = {
        app: { proxy: true, maxIpsCount: 2 },
        ip: "127.0.0.1",
        ips: ["203.0.113.9", "10.0.0.1"],
        headers: {}
      }
      assert.strictEqual(get_client_ip(proxiedTwoHopCtx), "203.0.113.9")

      // 2. Live IPsum Set reload + auth brute-force rate limiter over HTTP
      const logger = makeLogger()
      const app = new Koa()
      app.proxy = true
      app.context.miolo = { logger }

      ipsum_set_ips([])
      init_rate_limit_middleware(
        app,
        {
          max: 100,
          duration: 60000,
          ipsum_folder: "/nonexistent-ipsum-dir-for-test",
          auth: { max: 2, duration: 60000 }
        },
        ["/login"]
      )

      app.use((ctx) => {
        ctx.body = { ok: true, ip: get_client_ip(ctx) }
      })

      const server = http.createServer(app.callback())
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
      const { port } = server.address()
      const baseUrl = `http://127.0.0.1:${port}`

      t.after(async () => {
        ipsum_set_ips([])
        await new Promise((resolve) => server.close(resolve))
      })

      // Normal request succeeds
      const okRes = await fetch(`${baseUrl}/ping`, {
        headers: { "x-forwarded-for": "203.0.113.42" }
      })
      assert.strictEqual(okRes.status, 200)

      // Runtime IPsum update blocks the IP immediately without restart
      ipsum_set_ips(["203.0.113.42"])
      const blockedRes = await fetch(`${baseUrl}/ping`, {
        headers: { "x-forwarded-for": "203.0.113.42" }
      })
      assert.strictEqual(blockedRes.status, 403)

      // Stricter auth rate limiter on POST /login (max=2)
      const ipLogin = "198.51.100.77"
      const l1 = await fetch(`${baseUrl}/login`, {
        method: "POST",
        headers: { "x-forwarded-for": ipLogin }
      })
      const l2 = await fetch(`${baseUrl}/login`, {
        method: "POST",
        headers: { "x-forwarded-for": ipLogin }
      })
      const l3 = await fetch(`${baseUrl}/login`, {
        method: "POST",
        headers: { "x-forwarded-for": ipLogin }
      })
      assert.strictEqual(l1.status, 200)
      assert.strictEqual(l2.status, 200)
      assert.strictEqual(l3.status, 429)
      assert.ok(l3.headers.get("retry-after"))

      // Non-login endpoint is still accessible under general limit
      const otherRoute = await fetch(`${baseUrl}/ping`, {
        headers: { "x-forwarded-for": ipLogin }
      })
      assert.strictEqual(otherRoute.status, 200)
    }
  )

  await suite.test(
    "HTTP security headers, CSRF Fetch-Metadata/Origin check, and 1mb body limit",
    async (t) => {
      const logger = makeLogger()
      const app = new Koa()
      app.context.miolo = { logger }

      init_headers_middleware(app, {
        proxy: true,
        cors: false,
        csrf: {
          enabled: true,
          allowedOrigins: ["https://trusted.example"],
          exemptPaths: ["/webhook"]
        }
      })
      init_body_middleware(app)
      init_catcher_middleware(app)

      app.use((ctx) => {
        ctx.body = { ok: true, size: JSON.stringify(ctx.request.body || {}).length }
      })

      const server = http.createServer(app.callback())
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
      const { port } = server.address()
      const baseUrl = `http://127.0.0.1:${port}`

      t.after(async () => {
        await new Promise((resolve) => server.close(resolve))
      })

      // 1. Default security headers on plain HTTP (no HSTS)
      const getRes = await fetch(`${baseUrl}/ping`)
      assert.strictEqual(getRes.status, 200)
      assert.strictEqual(getRes.headers.get("x-content-type-options"), "nosniff")
      assert.strictEqual(getRes.headers.get("x-frame-options"), "DENY")
      assert.strictEqual(getRes.headers.get("referrer-policy"), "strict-origin-when-cross-origin")
      assert.ok(getRes.headers.get("permissions-policy"))
      assert.strictEqual(getRes.headers.get("x-dns-prefetch-control"), "off")
      assert.strictEqual(getRes.headers.get("strict-transport-security"), null)
      assert.strictEqual(getRes.headers.get("access-control-allow-origin"), null)

      // 2. HSTS sent when proxied over HTTPS
      const httpsRes = await fetch(`${baseUrl}/ping`, {
        headers: { "x-forwarded-proto": "https" }
      })
      assert.strictEqual(
        httpsRes.headers.get("strict-transport-security"),
        "max-age=31536000; includeSubDomains"
      )

      // 3. CSRF blocks cross-site Sec-Fetch-Site and cross-origin Origin on POST
      const csrfFetchSite = await fetch(`${baseUrl}/action`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "sec-fetch-site": "cross-site",
          origin: "https://evil.example"
        },
        body: JSON.stringify({ a: 1 })
      })
      assert.strictEqual(csrfFetchSite.status, 403)

      const csrfOriginOnly = await fetch(`${baseUrl}/action`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://evil.example"
        },
        body: JSON.stringify({ a: 1 })
      })
      assert.strictEqual(csrfOriginOnly.status, 403)

      // 4. CSRF allows GET cross-site, POST same-origin, POST allowedOrigins, POST exemptPaths, and non-browser POST
      const getCross = await fetch(`${baseUrl}/ping`, {
        headers: { "sec-fetch-site": "cross-site", origin: "https://evil.example" }
      })
      assert.strictEqual(getCross.status, 200)

      const postSameOrigin = await fetch(`${baseUrl}/action`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "sec-fetch-site": "same-origin",
          origin: baseUrl
        },
        body: JSON.stringify({ a: 1 })
      })
      assert.strictEqual(postSameOrigin.status, 200)

      const postAllowedOrigin = await fetch(`${baseUrl}/action`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "sec-fetch-site": "cross-site",
          origin: "https://trusted.example"
        },
        body: JSON.stringify({ a: 1 })
      })
      assert.strictEqual(postAllowedOrigin.status, 200)

      const postExempt = await fetch(`${baseUrl}/webhook`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "sec-fetch-site": "cross-site",
          origin: "https://evil.example"
        },
        body: JSON.stringify({ a: 1 })
      })
      assert.strictEqual(postExempt.status, 200)

      // 5. Default 1mb body limit rejects oversized JSON payloads with 413
      const oversized = JSON.stringify({ data: "x".repeat(1.2 * 1024 * 1024) })
      const tooBigRes = await fetch(`${baseUrl}/action`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: oversized
      })
      assert.strictEqual(tooBigRes.status, 413)
    }
  )

  await suite.test(
    "Guest auth signs & verifies HS256 tokens, rejects forged tokens, and sets HttpOnly/SameSite/correct maxAge",
    async (t) => {
      const logger = makeLogger()
      const app = new Koa()
      app.context.miolo = { logger }

      const tenDaysMs = 86400 * 10 * 1000
      init_guest_auth_middleware(
        app,
        {},
        {
          secret: "test-guest-secret-0123456789abcdef",
          options: {
            maxAge: tenDaysMs,
            secure: false,
            sameSite: "lax"
          }
        }
      )

      app.use((ctx) => {
        ctx.body = { token: ctx.session.token, authenticated: ctx.session.authenticated }
      })

      const server = http.createServer(app.callback())
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
      const { port } = server.address()
      const baseUrl = `http://127.0.0.1:${port}`

      t.after(async () => {
        await new Promise((resolve) => server.close(resolve))
      })

      // 1. First request issues a valid HS256 JWT with HttpOnly, SameSite=lax, and ~10-day expiration (not 27 years)
      const r1 = await fetch(`${baseUrl}/`)
      assert.strictEqual(r1.status, 200)
      const body1 = await r1.json()
      assert.strictEqual(body1.authenticated, true)
      assert.strictEqual(body1.token.split(".").length, 3)

      const setCookie = r1.headers.get("set-cookie") || ""
      assert.ok(/httponly/i.test(setCookie), "guest cookie must be HttpOnly")
      assert.ok(/samesite=lax/i.test(setCookie), "guest cookie must have SameSite=lax")

      const expiresMatch = setCookie.match(/expires=([^;]+)/i)
      assert.ok(expiresMatch, "guest cookie must have expires")
      const expiresMs = Date.parse(expiresMatch[1]) - Date.now()
      assert.ok(
        expiresMs > tenDaysMs - 60_000 && expiresMs < tenDaysMs + 60_000,
        `expected ~10 days expiration, got ${expiresMs}ms`
      )

      // 2. Sending the valid token back preserves the same token
      const r2 = await fetch(`${baseUrl}/`, {
        headers: { cookie: `token=${body1.token}` }
      })
      const body2 = await r2.json()
      assert.strictEqual(body2.token, body1.token)

      // 3. Forged / arbitrary / alg:none token is rejected and replaced with a new valid token
      const algNoneHeader = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString(
        "base64url"
      )
      const forgedPayload = Buffer.from(
        JSON.stringify({ admin: true, buid: "forged", exp: Math.floor(Date.now() / 1000) + 3600 })
      ).toString("base64url")
      const algNoneToken = `${algNoneHeader}.${forgedPayload}.`

      for (const badToken of ["arbitrary-garbage", `${body1.token}tampered`, algNoneToken]) {
        const res = await fetch(`${baseUrl}/`, {
          headers: { cookie: `token=${badToken}` }
        })
        const json = await res.json()
        assert.notStrictEqual(json.token, badToken, `forged token "${badToken}" must be replaced`)
        assert.strictEqual(json.token.split(".").length, 3)
      }
    }
  )

  await suite.test(
    "Session secret validation rejects missing, short, and placeholder secrets in production",
    async (t) => {
      const prevEnv = process.env.NODE_ENV
      t.after(() => {
        if (prevEnv === undefined) {
          delete process.env.NODE_ENV
        } else {
          process.env.NODE_ENV = prevEnv
        }
      })

      const strongSecret = "a1b2c3d4e5f60718293a4b5c6d7e8f90"

      assert.strictEqual(is_unsafe_session_secret(undefined), true)
      assert.strictEqual(is_unsafe_session_secret("short-secret"), true)
      assert.strictEqual(is_unsafe_session_secret("00000000-0000-0000-0000-000000000000"), true)
      assert.strictEqual(is_unsafe_session_secret("SUPER_SECRET_KEY_KERE"), true)
      assert.strictEqual(is_unsafe_session_secret("*secret*"), true)
      assert.strictEqual(is_unsafe_session_secret(strongSecret), false)

      // Production MUST throw on missing, short, or placeholder secrets
      process.env.NODE_ENV = "production"
      const prodLogger = makeLogger()
      for (const bad of [
        undefined,
        "",
        "too-short",
        "00000000-0000-0000-0000-000000000000",
        "SUPER_SECRET_KEY_KERE"
      ]) {
        assert.throws(
          () => resolve_session_secret(bad, prodLogger),
          /Unsafe or missing session\.secret/
        )
      }
      assert.strictEqual(resolve_session_secret(strongSecret, prodLogger), strongSecret)

      // Non-production warns and generates an ephemeral 64-hex secret when missing
      process.env.NODE_ENV = "development"
      const devLogger = makeLogger()
      const generated = resolve_session_secret(undefined, devLogger)
      assert.match(generated, /^[0-9a-f]{64}$/)
      assert.ok(devLogger.logs.warn.length >= 1)
    }
  )

  await suite.test(
    "SMTP defaults enforce TLS certificate validation (rejectUnauthorized: true)",
    (t) => {
      const prevReject = process.env.MIOLO_MAILER_TLS_REJECT_UNAUTHORIZED
      const prevPort = process.env.MIOLO_MAILER_PORT
      const prevReqTls = process.env.MIOLO_MAILER_REQUIRE_TLS

      t.after(() => {
        if (prevReject === undefined) delete process.env.MIOLO_MAILER_TLS_REJECT_UNAUTHORIZED
        else process.env.MIOLO_MAILER_TLS_REJECT_UNAUTHORIZED = prevReject
        if (prevPort === undefined) delete process.env.MIOLO_MAILER_PORT
        else process.env.MIOLO_MAILER_PORT = prevPort
        if (prevReqTls === undefined) delete process.env.MIOLO_MAILER_REQUIRE_TLS
        else process.env.MIOLO_MAILER_REQUIRE_TLS = prevReqTls
      })

      delete process.env.MIOLO_MAILER_TLS_REJECT_UNAUTHORIZED
      delete process.env.MIOLO_MAILER_PORT
      delete process.env.MIOLO_MAILER_REQUIRE_TLS

      const defCfg = make_config_defaults()
      assert.strictEqual(defCfg.mail.options.tls.rejectUnauthorized, true)
      assert.strictEqual(defCfg.mail.options.port, 587)

      process.env.MIOLO_MAILER_TLS_REJECT_UNAUTHORIZED = "false"
      process.env.MIOLO_MAILER_REQUIRE_TLS = "true"
      const customCfg = make_config_defaults()
      assert.strictEqual(customCfg.mail.options.tls.rejectUnauthorized, false)
      assert.strictEqual(customCfg.mail.options.requireTLS, true)
    }
  )

  await suite.test(
    "Log redaction strips passwords, tokens, and secrets from request/session/response logs",
    async (t) => {
      // 1. Direct redaction utility checks including circular reference
      const circular = { username: "alice", password: "SuperSecretPassword123!" }
      circular.self = circular
      const out = safe_stringify_redacted(circular)
      assert.ok(out.includes('"username":"alice"'))
      assert.ok(!out.includes("SuperSecretPassword123!"))
      assert.ok(out.includes('"[REDACTED]"'))
      assert.ok(out.includes('"[Circular]"'))
      assert.strictEqual(mask_secret_id("1234567890abcdef"), "123456...")

      // 2. End-to-end request middleware log check
      const logger = makeLogger()
      const app = new Koa()
      app.context.miolo = { logger }
      app.use(bodyParser())
      init_request_middleware(app, {})

      app.use((ctx) => {
        ctx.session = {
          user: { id: 1, name: "alice", token: "SecretGuestTokenXYZ" },
          oauth_google_state: "SecretOauthState999",
          token: "SecretSessionToken888"
        }
        ctx.body = { ok: true, api_key: "SecretApiKey777" }
      })

      const server = http.createServer(app.callback())
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
      const { port } = server.address()
      const baseUrl = `http://127.0.0.1:${port}`

      t.after(async () => {
        await new Promise((resolve) => server.close(resolve))
      })

      await fetch(`${baseUrl}/api/user/chpwd`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          username: "alice",
          passwords: { current: "OldPass!123", new: "NewPass!456" },
          password: "DirectPassword!789"
        })
      })

      const allLogs = [
        ...logger.logs.info,
        ...logger.logs.debug,
        ...logger.logs.silly,
        ...logger.logs.warn,
        ...logger.logs.error
      ].join("\n")

      for (const secret of [
        "OldPass!123",
        "NewPass!456",
        "DirectPassword!789",
        "SecretGuestTokenXYZ",
        "SecretOauthState999",
        "SecretSessionToken888",
        "SecretApiKey777"
      ]) {
        assert.ok(!allLogs.includes(secret), `log output must never contain "${secret}"`)
      }
      assert.ok(allLogs.includes("[REDACTED]"))
    }
  )

  await suite.test(
    "Error responses hide stack traces & internal SQL errors in prod and error emails escape HTML",
    async (t) => {
      const prevEnv = process.env.NODE_ENV
      t.after(() => {
        if (prevEnv === undefined) delete process.env.NODE_ENV
        else process.env.NODE_ENV = prevEnv
      })

      // 1. buildErrorEmailBody escapes HTML in message, stack, and metadata + redacts secrets
      const emailHtml = buildErrorEmailBody({
        timestamp: "2026-12-21T00:00:00Z",
        level: "error",
        message: 'Boom <img src=x onerror=alert(1)>\n<a href="https://evil.example">Click</a>',
        stack: "Error: <script>alert(1)</script>\n  at /srv/secret/app.mjs:10",
        "<badKey>": { note: "<b>phish</b>", password: "EmailLeakPassword!" }
      })
      assert.ok(!emailHtml.includes("<img src=x"))
      assert.ok(!emailHtml.includes("<script>alert(1)</script>"))
      assert.ok(!emailHtml.includes("<badKey>"))
      assert.ok(!emailHtml.includes("<b>phish</b>"))
      assert.ok(!emailHtml.includes("EmailLeakPassword!"))
      assert.ok(emailHtml.includes("&lt;img src=x"))
      assert.ok(emailHtml.includes("&lt;script&gt;alert(1)&lt;/script&gt;"))
      assert.ok(emailHtml.includes("[REDACTED]"))

      // 2. SSR render error escapes stack in dev and hides stack completely in production
      const logger = makeLogger()
      const throwingRender = () => {
        throw new Error("SSR fail <script>alert(1)</script>")
      }

      process.env.NODE_ENV = "development"
      const devRenderer = await ssr_html_renderer_make(
        { vite: {} },
        { server: "false" },
        "",
        "./build/cli/app.js",
        async (_app, _ctx, baseHtml) => [baseHtml, throwingRender]
      )
      const devHtml = await devRenderer({ miolo: { logger } }, {})
      assert.ok(!devHtml.includes("<script>alert(1)</script>"))
      assert.ok(devHtml.includes("&lt;script&gt;alert(1)&lt;/script&gt;"))

      process.env.NODE_ENV = "production"
      const prodHtml = await devRenderer({ miolo: { logger } }, {})
      assert.ok(!prodHtml.includes("SSR fail"))
      assert.ok(!prodHtml.includes("MIOLO: SSR Error"))
      assert.ok(prodHtml.includes("Internal Server Error"))

      // 3. Queries route catch hides internal DB error messages in production
      const router = new Router()
      attachQueriesRoutes(
        router,
        [
          {
            prefix: "/api",
            routes: [
              {
                url: "db-crash",
                method: "GET",
                auth: { require: false },
                callback: async () => {
                  throw new Error('relation "secret_table" does not exist at line 42')
                }
              }
            ]
          }
        ],
        logger
      )
      const layer = router.stack.find((l) => l.path === "/api/db-crash")
      const ctx = {
        request: { url: "/api/db-crash", body: {} },
        miolo: { logger },
        status: 200,
        body: undefined
      }
      await layer.stack[0](ctx)
      assert.strictEqual(ctx.status, 500)
      assert.deepStrictEqual(ctx.body, { ok: false, error: "Internal Server Error" })
    }
  )

  await suite.test(
    "Redis cache options include password without username and URL-encode special characters",
    () => {
      const logger = makeLogger()

      // 1. Password-only (standard Redis requirepass) with special chars (@, :, /, #)
      const passOnly = miolo_cacher_options_for_session(
        {
          cache: {
            default: {
              type: "redis",
              redis: { host: "127.0.0.1", port: 6379, password: "p@ss:word/#1" }
            },
            session: { namespace: "miolo-session" }
          }
        },
        logger
      )
      assert.strictEqual(passOnly.redis.url, "redis://:p%40ss%3Aword%2F%231@127.0.0.1:6379")

      // 2. Username + password + TLS
      const aclTls = miolo_cacher_options_for_session(
        {
          cache: {
            default: {
              type: "redis",
              redis: {
                host: "redis.internal",
                port: 6380,
                username: "app@user",
                password: "s:e/c#ret",
                tls: true
              }
            },
            session: { namespace: "miolo-session" }
          }
        },
        logger
      )
      assert.strictEqual(
        aclTls.redis.url,
        "rediss://app%40user:s%3Ae%2Fc%23ret@redis.internal:6380"
      )

      // 3. No credentials -> plain redis://host:port
      const noAuth = miolo_cacher_options_for_session(
        {
          cache: {
            default: {
              type: "redis",
              redis: { host: "127.0.0.1", port: 6379 }
            },
            session: { namespace: "miolo-session" }
          }
        },
        logger
      )
      assert.strictEqual(noAuth.redis.url, "redis://127.0.0.1:6379")
    }
  )

  await suite.test(
    "Basic auth preserves colons in passwords, sends WWW-Authenticate, unwraps [user, msg], and Parser validates strictly",
    async (t) => {
      // 1. Basic auth HTTP test
      const logger = makeLogger()
      const app = new Koa()
      app.context.miolo = { logger }

      init_basic_auth_middleware(app, {
        realm: 'Admin "Zone"',
        auth_user: async (username, password) => {
          if (username === "alice" && password === "p@ss:with:colons") {
            return [{ id: 1, username: "alice" }, undefined]
          }
          return [undefined, "Invalid credentials"]
        }
      })

      app.use((ctx) => {
        ctx.body = { ok: true, user: ctx.session.user }
      })

      const server = http.createServer(app.callback())
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
      const { port } = server.address()
      const baseUrl = `http://127.0.0.1:${port}`

      t.after(async () => {
        await new Promise((resolve) => server.close(resolve))
      })

      // Missing auth -> 401 with real WWW-Authenticate header and ok: false
      const noHdr = await fetch(`${baseUrl}/`)
      assert.strictEqual(noHdr.status, 401)
      assert.strictEqual(
        noHdr.headers.get("www-authenticate"),
        'Basic realm="Admin \\"Zone\\"", charset="UTF-8"'
      )
      assert.strictEqual((await noHdr.json()).ok, false)

      // Non-Basic scheme (Bearer) -> 401
      const bearer = await fetch(`${baseUrl}/`, {
        headers: { authorization: "Bearer some-jwt-token" }
      })
      assert.strictEqual(bearer.status, 401)

      // Wrong password returning [undefined, msg] MUST fail with 401 (no tuple truthiness bypass)
      const wrongCreds = Buffer.from("alice:wrong").toString("base64")
      const wrongRes = await fetch(`${baseUrl}/`, {
        headers: { authorization: `Basic ${wrongCreds}` }
      })
      assert.strictEqual(wrongRes.status, 401)

      // Password containing colons succeeds and unwraps user object from [user, msg]
      const goodCreds = Buffer.from("alice:p@ss:with:colons").toString("base64")
      const goodRes = await fetch(`${baseUrl}/`, {
        headers: { authorization: `Basic ${goodCreds}` }
      })
      assert.strictEqual(goodRes.status, 200)
      assert.deepStrictEqual(await goodRes.json(), {
        ok: true,
        user: { id: 1, username: "alice" }
      })

      // 2. Parser strict validation checks
      const p = new Parser()
      assert.strictEqual(p.parse_value_float("12.5"), 12.5)
      assert.strictEqual(typeof p.parse_value_float("12.5"), "number")
      assert.strictEqual(p.parse_value_float("12.5; DROP TABLE", false, null), null)
      assert.strictEqual(p.parse_value_float("", false, null), null)
      assert.strictEqual(p.parse_value_float("Infinity", false, null), null)

      assert.strictEqual(p.parse_value_int("42"), 42)
      assert.strictEqual(p.parse_value_int("42; DROP TABLE", false, null), null)
      assert.strictEqual(p.parse_value_int("12.5", false, null), null)

      assert.strictEqual(p.parse_value_bool(undefined, false, true), true)
      assert.throws(() => p.parse_value_bool(undefined, true), /Wrong bool value passed/)

      assert.strictEqual(p.parse_value_obj([1, 2], false, null), null)
      assert.deepStrictEqual(p.parse_value_obj({ a: 1 }), { a: 1 })
    }
  )

  await suite.test(
    "miolo_crypt hashes with per-user salted scrypt, wraps legacy HMAC-SHA512, and generates tokens/passwords",
    async () => {
      assert.strictEqual(Object.isFrozen(miolo_crypt), true)

      // 1. Per-user random salt produces distinct scrypt hashes
      const h1 = await miolo_crypt.hashPassword("my-secret-pwd")
      const h2 = await miolo_crypt.hashPassword("my-secret-pwd")
      assert.notStrictEqual(h1, h2)
      assert.strictEqual(miolo_crypt.isScryptHash(h1), true)

      // Pure scrypt verifies WITHOUT legacySalt
      assert.deepStrictEqual(await miolo_crypt.verifyPassword("my-secret-pwd", h1, undefined), {
        valid: true,
        needsRehash: false
      })
      assert.deepStrictEqual(await miolo_crypt.verifyPassword("wrong-pwd", h1, undefined), {
        valid: false,
        needsRehash: false
      })

      // 2. Raw legacy HMAC-SHA512 -> offline wrapped scrypt-sha512 -> triggers needsRehash on login
      const rawLegacy = miolo_crypt.sha512("legacy-pwd", "old-salt")
      assert.strictEqual(miolo_crypt.isRawLegacySha512Hash(rawLegacy), true)
      assert.deepStrictEqual(
        await miolo_crypt.verifyPassword("legacy-pwd", rawLegacy, "old-salt"),
        {
          valid: true,
          needsRehash: true
        }
      )

      const wrapped = await miolo_crypt.wrapLegacyHash(rawLegacy)
      assert.strictEqual(miolo_crypt.isWrappedLegacyHash(wrapped), true)
      assert.deepStrictEqual(await miolo_crypt.verifyPassword("legacy-pwd", wrapped, "old-salt"), {
        valid: true,
        needsRehash: true
      })
      assert.deepStrictEqual(await miolo_crypt.verifyPassword("wrong", wrapped, "old-salt"), {
        valid: false,
        needsRehash: false
      })
      assert.deepStrictEqual(await miolo_crypt.verifyPassword("legacy-pwd", wrapped, undefined), {
        valid: false,
        needsRehash: false
      })

      // 3. Token, SHA-256, and unbiased random password helpers
      const tok = miolo_crypt.generateToken(32)
      assert.match(tok, /^[0-9a-f]{64}$/)
      assert.match(miolo_crypt.sha256(tok), /^[0-9a-f]{64}$/)
      assert.strictEqual(miolo_crypt.generateRandomPassword().length, 18)
      assert.strictEqual(miolo_crypt.generateRandomPassword(24).length, 24)
    }
  )

  await suite.test(
    "miolo_db_make_filter enforces field allowlist, validates SQL identifiers/ops, escapes ILIKE, and miolo_schemas exposes Joi presets",
    () => {
      // 1. Requires non-empty options.fields allowlist
      assert.throws(() => miolo_db_make_filter({ id: 1 }), /allowlist is required/)
      assert.throws(
        () => miolo_db_make_filter({ id: 1 }, {}, { fields: [] }),
        /allowlist is required/
      )

      // 2. Rejects invalid field names, aliases, operators, and coalesce defaults
      assert.throws(
        () => miolo_db_make_filter({ id: 1 }, {}, { fields: ["id; DROP TABLE todo"] }),
        /Invalid SQL field/
      )
      assert.throws(
        () =>
          miolo_db_make_filter(
            { id: 1 },
            { id: { alias: "t.id; DROP TABLE todo" } },
            { fields: ["id"] }
          ),
        /Invalid SQL alias/
      )
      assert.throws(
        () => miolo_db_make_filter({ id: 1 }, { id: { op: "= 1 OR 1=1 --" } }, { fields: ["id"] }),
        /Disallowed SQL operator/
      )
      assert.throws(
        () =>
          miolo_db_make_filter(
            { done: false },
            { done: { coalesce: "FALSE); DROP TABLE todo;--" } },
            { fields: ["done"] }
          ),
        /Invalid coalesce default/
      )

      // 3. Silently ignores keys not in options.fields (prevents SQL injection via extra keys)
      const [whereSafe, valsSafe] = miolo_db_make_filter(
        { id: 5, "1=1 OR id": 999, ignored: "x" },
        {},
        { fields: ["id"] }
      )
      assert.strictEqual(whereSafe, " WHERE id = $1")
      assert.deepStrictEqual(valsSafe, [5])

      // 4. Boolean first clause + second parameterized clause (no duplicate WHERE) + coalesce: false
      const [whereBool, valsBool] = miolo_db_make_filter(
        { done: false, description: "100%_test\\path", created_by: 7 },
        {
          done: { alias: "t.done", coalesce: false },
          description: { alias: "t.description", contains: true },
          created_by: { alias: "t.created_by" }
        },
        { fields: ["done", "description", "created_by"] }
      )
      assert.strictEqual(
        whereBool,
        " WHERE COALESCE(t.done, FALSE) IS FALSE AND t.description ILIKE $1 ESCAPE '\\' AND t.created_by = $2"
      )
      assert.deepStrictEqual(valsBool, ["%100\\%\\_test\\\\path%", 7])
      assert.strictEqual(miolo_escape_ilike("a%b_c\\d"), "a\\%b\\_c\\\\d")

      // 5. Array IN ($N:csv), empty array guard, and startWithWhere: false
      const [whereArr, valsArr] = miolo_db_make_filter(
        { id: [1, 2, 3], empty_ids: [] },
        {},
        { fields: ["id", "empty_ids"], startWithWhere: false }
      )
      assert.strictEqual(whereArr, " AND id IN ($1:csv) AND empty_ids IS NULL AND 1 = 0")
      assert.deepStrictEqual(valsArr, [[1, 2, 3]])

      // 6. miolo_schemas is frozen and validates common Joi presets
      assert.strictEqual(Object.isFrozen(miolo_schemas), true)
      assert.strictEqual(miolo_schemas.req_int.validate(42).value, 42)
      assert.ok(miolo_schemas.req_int.validate(undefined).error)
      assert.strictEqual(miolo_schemas.opt_int.validate(null).value, undefined)
      assert.strictEqual(miolo_schemas.opt_int_null.validate(null).value, null)
      assert.strictEqual(miolo_schemas.req_str.validate("abc").value, "abc")
      assert.ok(miolo_schemas.req_str.validate("").error)
      assert.strictEqual(miolo_schemas.bool_false.validate(undefined).value, false)
      assert.strictEqual(miolo_schemas.bool_true.validate(undefined).value, true)
      assert.strictEqual(miolo_schemas.bool_null.validate(null).value, null)
    }
  )

  await suite.test(
    "PID file uses private 0700 dir, blocks symlinks/traversal/invalid PIDs, stop sends SIGTERM, and create-bin escapes names",
    async (t) => {
      const prevPidDir = process.env.MIOLO_PID_DIR
      const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "miolo-other03-"))
      const pidDir = path.join(tmpBase, "pids")
      process.env.MIOLO_PID_DIR = pidDir

      t.after(() => {
        if (prevPidDir === undefined) delete process.env.MIOLO_PID_DIR
        else process.env.MIOLO_PID_DIR = prevPidDir
        fs.rmSync(tmpBase, { recursive: true, force: true })
      })

      // 1. Path traversal in appName is sanitized inside pidDir with 0700 perms
      const pidPath = pidFilePathFor("../../etc/passwd")
      assert.strictEqual(path.dirname(pidPath), pidDir)
      assert.strictEqual(fs.statSync(pidDir).mode & 0o777, 0o700)

      // 2. Create, read, and remove PID file
      const createdPid = pidFileCreate("my-app")
      assert.strictEqual(createdPid, process.pid)
      assert.strictEqual(pidFileRead("my-app"), process.pid)
      assert.strictEqual(fs.statSync(pidFilePathFor("my-app")).mode & 0o777, 0o600)
      pidFileRemove("my-app")
      assert.strictEqual(fs.existsSync(pidFilePathFor("my-app")), false)

      // 3. Rejects invalid / unsafe PID values (0, 1, negative, non-numeric)
      for (const badPid of ["0", "1", "-5", "123;rm -rf /", "abc"]) {
        fs.writeFileSync(pidFilePathFor("bad-app"), badPid, "utf8")
        assert.throws(() => pidFileRead("bad-app"))
      }

      // 4. Rejects symlink PID files
      const targetFile = path.join(tmpBase, "target.txt")
      fs.writeFileSync(targetFile, "99999", "utf8")
      fs.symlinkSync(targetFile, pidFilePathFor("sym-app"))
      assert.throws(() => pidFileRead("sym-app"))
      assert.throws(() => pidFileCreate("sym-app"))

      // 5. stop() sends SIGTERM first and cleans up PID file
      const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
        stdio: "ignore"
      })
      const exitPromise = new Promise((resolve) => {
        child.once("exit", (code, signal) => resolve({ code, signal }))
      })
      fs.writeFileSync(pidFilePathFor("child-app"), String(child.pid), "utf8")

      const stopRes = await stopServer("child-app")
      const exitInfo = await exitPromise
      assert.strictEqual(stopRes, 1)
      assert.strictEqual(exitInfo.signal, "SIGTERM")
      assert.strictEqual(fs.existsSync(pidFilePathFor("child-app")), false)
    }
  )

  await suite.test(
    "V2 Bloque 1: XFF anti-spoofing, case-insensitive/async auth limiter, CSRF scheme/Referer, CORS credentials guard, catcher headers, and redaction",
    async (t) => {
      // 1. CORS credentials: true without explicit non-wildcard origin must throw
      const badCorsApp = new Koa()
      badCorsApp.context.miolo = { logger: makeLogger() }
      assert.throws(
        () => init_headers_middleware(badCorsApp, { cors: { credentials: true } }),
        /Refusing insecure CORS/
      )
      assert.throws(
        () => init_headers_middleware(badCorsApp, { cors: { credentials: true, origin: "*" } }),
        /Refusing insecure CORS/
      )

      // 2. Outbound proxy requires explicit path and target (no proxy.miolo.com default)
      assert.throws(
        () => init_outbound_proxy_middleware(badCorsApp, {}),
        /requires explicit 'path'/
      )

      // 3. Expanded redaction & null-prototype output & log sanitization
      const redacted = redact_sensitive({
        sessionId: "sess-abc",
        externalKey: "ext-123",
        sid: "sid-456",
        csrfToken: "csrf-789",
        jwt: "eyJ.abc.def",
        salt: "my-salt",
        safe: "ok"
      })
      assert.strictEqual(Object.getPrototypeOf(redacted), null)
      assert.strictEqual(redacted.sessionId, "[REDACTED]")
      assert.strictEqual(redacted.externalKey, "[REDACTED]")
      assert.strictEqual(redacted.sid, "[REDACTED]")
      assert.strictEqual(redacted.csrfToken, "[REDACTED]")
      assert.strictEqual(redacted.jwt, "[REDACTED]")
      assert.strictEqual(redacted.salt, "[REDACTED]")
      assert.strictEqual(redacted.safe, "ok")
      assert.strictEqual(sanitize_log_str("hello\r\n\x1b[31mworld\x1b[0m"), "hello  world")

      // 4. End-to-end HTTP server with proxy trust, rate limit (async whitelist), CSRF, catcher
      const logger = makeLogger()
      const app = new Koa()
      app.context.miolo = { logger }
      init_catcher_middleware(app)
      init_headers_middleware(app, { proxy: true, maxIpsCount: 1 })
      init_rate_limit_middleware(
        app,
        {
          max: 100,
          duration: 60000,
          maxTrackedIps: 3,
          ipsum_folder: "/nonexistent-ipsum-dir-for-test",
          whitelist: async () => false,
          auth: { max: 2, duration: 60000 }
        },
        ["/login"]
      )
      app.use((ctx) => {
        if (ctx.path === "/boom") {
          ctx.throw(500, "secret crash")
        }
        ctx.body = { ok: true, ip: get_client_ip(ctx) }
      })

      const server = http.createServer(app.callback())
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
      const { port } = server.address()
      const baseUrl = `http://127.0.0.1:${port}`

      t.after(async () => {
        await new Promise((resolve) => server.close(resolve))
      })

      // XFF spoofing: attacker prepends 1.2.3.4, NGINX appends real 198.51.100.88 -> must resolve 198.51.100.88
      const xffRes = await fetch(`${baseUrl}/ping`, {
        headers: { "x-forwarded-for": "1.2.3.4, 198.51.100.88" }
      }).then((r) => r.json())
      assert.strictEqual(xffRes.ip, "198.51.100.88")

      // Auth brute-force limiter blocks /LOGIN and /login/ (case/slash normalized) and awaits async whitelist
      const ipBf = "203.0.113.55"
      const r1 = await fetch(`${baseUrl}/LOGIN`, {
        method: "POST",
        headers: { "x-forwarded-for": ipBf }
      })
      const r2 = await fetch(`${baseUrl}/login/`, {
        method: "POST",
        headers: { "x-forwarded-for": ipBf }
      })
      const r3 = await fetch(`${baseUrl}/Login`, {
        method: "POST",
        headers: { "x-forwarded-for": ipBf }
      })
      assert.strictEqual(r1.status, 200)
      assert.strictEqual(r2.status, 200)
      assert.strictEqual(r3.status, 429)

      // CSRF blocks http:// Origin against https:// request (scheme mismatch)
      const schemeMismatch = await fetch(`${baseUrl}/action`, {
        method: "POST",
        headers: {
          "x-forwarded-proto": "https",
          origin: baseUrl
        }
      })
      assert.strictEqual(schemeMismatch.status, 403)

      // CSRF blocks cross-origin Referer when Origin & Sec-Fetch-Site are absent
      const badReferer = await fetch(`${baseUrl}/action`, {
        method: "POST",
        headers: {
          referer: "https://evil.example/form"
        }
      })
      assert.strictEqual(badReferer.status, 403)

      // Catcher preserves security headers and does not log query-string secrets
      const boomRes = await fetch(`${baseUrl}/boom?token=SUPER_SECRET_QS_TOKEN`)
      assert.strictEqual(boomRes.status, 500)
      assert.strictEqual(boomRes.headers.get("x-content-type-options"), "nosniff")
      assert.strictEqual(boomRes.headers.get("x-frame-options"), "DENY")
      const errLogs = logger.logs.error.join("\n")
      assert.ok(!errLogs.includes("SUPER_SECRET_QS_TOKEN"), "query string must not be logged")
    }
  )

  await suite.test(
    "V2 Bloque 2: Basic path normalization, session store redis override, rotated sessionId, no zombie sessions, Socket logout disconnect & isolation, secret entropy, guest fail-closed, and scrypt bounds",
    async (t) => {
      // 1. V2-05: combined cache type is forced to redis for session store
      const sessStore = init_session_cache_store(
        { default: { type: "combined", version: 1 } },
        makeLogger()
      )
      assert.strictEqual(sessStore.options.type, "redis")

      // 2. V2-16: _sanitize_redirect_url blocks dot-segment protocol-relative bypasses in a single pass
      assert.strictEqual(_sanitize_redirect_url("/.//evil.com"), "/")
      assert.strictEqual(_sanitize_redirect_url("/..//evil.com"), "/")
      assert.strictEqual(_sanitize_redirect_url("/%2e//evil.com"), "/")
      assert.strictEqual(_sanitize_redirect_url("/dashboard?tab=1#top"), "/dashboard?tab=1#top")

      // 3. V2-17: resolve_session_secret replaces placeholder/low-entropy secrets with real random secret in non-prod
      const prevEnv = process.env.NODE_ENV
      t.after(() => {
        if (prevEnv === undefined) delete process.env.NODE_ENV
        else process.env.NODE_ENV = prevEnv
      })
      process.env.NODE_ENV = "development"
      assert.strictEqual(is_unsafe_session_secret("0".repeat(32)), true)
      const replaced = resolve_session_secret("00000000-0000-0000-0000-000000000000", makeLogger())
      assert.notStrictEqual(replaced, "00000000-0000-0000-0000-000000000000")
      assert.match(replaced, /^[0-9a-f]{64}$/)

      // 4. V2-23: miolo_crypt handles uppercase legacy SHA-512 and rejects invalid scrypt params safely
      const upperLegacy = miolo_crypt.sha512("pw-upper", "salt-x").toUpperCase()
      const wrappedUpper = await miolo_crypt.wrapLegacyHash(upperLegacy)
      assert.deepStrictEqual(await miolo_crypt.verifyPassword("pw-upper", wrappedUpper, "salt-x"), {
        valid: true,
        needsRehash: true
      })
      assert.deepStrictEqual(
        await miolo_crypt.verifyPassword("pw", "scrypt$12345$8$1$salt$00".padEnd(150, "0")),
        { valid: false, needsRehash: false }
      )
      assert.deepStrictEqual(
        await miolo_crypt.verifyPassword(
          "pw",
          "scrypt$1048576$64$1$salt$deadbeefdeadbeefdeadbeefdeadbeef"
        ),
        { valid: false, needsRehash: false }
      )

      // 5. V2-15: guest auth with make_guest_token without verify_guest_token throws in prod
      process.env.NODE_ENV = "production"
      const prodGuestApp = new Koa()
      prodGuestApp.context.miolo = { logger: makeLogger() }
      assert.throws(
        () =>
          init_guest_auth_middleware(
            prodGuestApp,
            { make_guest_token: () => "custom-token" },
            { secret: "a1b2c3d4e5f60718293a4b5c6d7e8f90" }
          ),
        /verify_guest_token/
      )
      process.env.NODE_ENV = "development"

      // 6. V2-04: Basic auth path matching is case-insensitive & slash-normalized and rejects falsy user
      const basicApp = new Koa()
      basicApp.context.miolo = { logger: makeLogger() }
      assert.throws(() => init_basic_auth_middleware(basicApp, {}), /auth_user must be a function/)
      init_basic_auth_middleware(basicApp, {
        paths: ["/admin/"],
        auth_user: async (u, p) =>
          u === "root" && p === "ok" ? { id: 1 } : u === "zero" ? 0 : null
      })
      basicApp.use((ctx) => {
        ctx.body = { ok: true, path: ctx.path }
      })
      const basicSrv = http.createServer(basicApp.callback())
      await new Promise((resolve) => basicSrv.listen(0, "127.0.0.1", resolve))
      const basicUrl = `http://127.0.0.1:${basicSrv.address().port}`
      t.after(() => new Promise((resolve) => basicSrv.close(resolve)))

      assert.strictEqual((await fetch(`${basicUrl}/ADMIN/users`)).status, 401)
      assert.strictEqual((await fetch(`${basicUrl}/admin`)).status, 401)
      assert.strictEqual(
        (
          await fetch(`${basicUrl}/admin`, {
            headers: { authorization: `Basic ${Buffer.from("zero:x").toString("base64")}` }
          })
        ).status,
        401
      )
      assert.strictEqual((await fetch(`${basicUrl}/public`)).status, 200)

      // 7. V2-06, V2-07, V2-16: Rotated externalKey, no zombie session, error hiding, Google routes disabled,
      //    and Socket.IO disconnects on logout + isolates namespace ctx + handles bad .sig cleanly
      const logger = makeLogger()
      const app = new Koa()
      const cacheConfig = {
        default: { type: "memory", version: 1, clean: false },
        session: { namespace: "test-v2-sess", ttl: 60000 }
      }
      const cache = init_context_cache({ cache: cacheConfig }, logger)
      await cache.init()
      app.context.miolo = { logger, cache }
      app.use(bodyParser())

      let afterLoginExternalKey
      let afterLoginSessionId
      init_passport_auth_middleware(
        app,
        {
          find_user_by_id: async (id) => (id === 9 ? { id: 9, username: "alice" } : undefined),
          local_auth_user: async (username, password) => {
            if (username === "boom") {
              throw new Error("SELECT secret_sql_error FROM internal_table")
            }
            return username === "alice" && password === "secret"
              ? [{ id: 9, username: "alice" }, undefined]
              : [undefined, "Invalid"]
          },
          after_login_callback: (ctx) => {
            afterLoginExternalKey = ctx.session?.externalKey
            afterLoginSessionId = ctx.sessionId
          }
        },
        {
          secret: "a1b2c3d4e5f60718293a4b5c6d7e8f90",
          options: { key: "test.v2.sess", secure: false, sameSite: "lax" }
        },
        cacheConfig
      )
      await app.initSessionStore()

      const server = http.createServer(app.callback())
      app.http = { server }
      let namespaceListenerCalled = false
      let namespaceSeenUser
      let namespaceSeenMiolo = false
      init_socket(app, {
        enabled: true,
        userRooms: true,
        ssr: { enabled: true },
        namespaces: [
          {
            name: "mutate-test",
            listener: (ctx) => {
              namespaceListenerCalled = true
              namespaceSeenUser = ctx.mioloUser
              namespaceSeenMiolo = Boolean(ctx.miolo?.logger && ctx.socket?.id)
              ctx.pollutedProp = "should-not-leak"
            }
          }
        ]
      })
      const io = app.context.miolo.io

      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
      const baseUrl = `http://127.0.0.1:${server.address().port}`
      t.after(async () => {
        await io.close()
        await new Promise((resolve) => server.close(resolve))
        await app.closeSessionStore()
        await cache.close()
      })

      // Google routes not registered when google_client_id is unset
      assert.strictEqual((await fetch(`${baseUrl}/auth/google`)).status, 404)

      // Failed login hides DB exception details and does NOT persist a zombie session cookie
      const boomLogin = await fetch(`${baseUrl}/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: "boom", password: "x" })
      })
      assert.strictEqual(boomLogin.status, 401)
      const boomJson = await boomLogin.json()
      assert.ok(!JSON.stringify(boomJson).includes("secret_sql_error"))
      const boomCookies = boomLogin.headers.getSetCookie?.() || []
      assert.ok(
        !boomCookies.some((c) => c.startsWith("test.v2.sess=") && !c.startsWith("test.v2.sess=;")),
        "failed login must not persist a zombie session cookie"
      )

      // Successful login rotates externalKey and exposes the NEW externalKey in after_login_callback
      const loginRes = await fetch(`${baseUrl}/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: "alice", password: "secret" })
      })
      assert.strictEqual(loginRes.status, 200)
      const setCookies = loginRes.headers.getSetCookie?.() || []
      const cookieHeader = setCookies.map((c) => c.split(";")[0]).join("; ")
      const sessCookiePair = setCookies
        .map((c) => c.split(";")[0])
        .find((c) => c.startsWith("test.v2.sess="))
      const cookieExternalKey = sessCookiePair.slice("test.v2.sess=".length)
      assert.strictEqual(afterLoginExternalKey, cookieExternalKey)
      assert.ok(afterLoginSessionId?.includes(cookieExternalKey))

      // Bad .sig cookie on WebSocket upgrade must reject cleanly without TypeError
      const errCountBefore = logger.logs.error.length
      const badSigClient = ioClient(baseUrl, {
        transports: ["websocket"],
        reconnection: false,
        extraHeaders: {
          cookie: `${sessCookiePair}; test.v2.sess.sig=tampered`,
          origin: baseUrl
        }
      })
      await new Promise((resolve) => badSigClient.once("connect_error", resolve))
      badSigClient.close()
      assert.strictEqual(logger.logs.error.length, errCountBefore)

      // Valid socket connects, namespace listener does not pollute app.context, and POST /logout disconnects it
      const authedClient = ioClient(baseUrl, {
        transports: ["websocket"],
        reconnection: false,
        extraHeaders: { cookie: cookieHeader, origin: baseUrl }
      })
      await new Promise((resolve, reject) => {
        authedClient.once("connect", resolve)
        authedClient.once("connect_error", reject)
      })
      const errBeforeNs = logger.logs.error.length
      authedClient.emit("mutate-test")
      await new Promise((r) => setTimeout(r, 30))
      assert.strictEqual(namespaceListenerCalled, true)
      assert.strictEqual(namespaceSeenUser, 9)
      assert.strictEqual(namespaceSeenMiolo, true)
      assert.strictEqual(logger.logs.error.length, errBeforeNs)
      assert.strictEqual(app.context.pollutedProp, undefined)

      const disconnectedPromise = new Promise((resolve) => {
        authedClient.once("disconnect", resolve)
      })
      const logoutRes = await fetch(`${baseUrl}/logout`, {
        method: "POST",
        headers: { cookie: cookieHeader }
      })
      assert.strictEqual(logoutRes.status, 200)
      await disconnectedPromise
      authedClient.close()
    }
  )

  await suite.test(
    "V2 Bloque 3: CRUD id/created_by guards, Queries undefined-body schema bypass fix, filter array/contains fixes, and SSR cache/method/user hardening",
    async (t) => {
      const prevEnv = process.env.NODE_ENV
      t.after(() => {
        if (prevEnv === undefined) delete process.env.NODE_ENV
        else process.env.NODE_ENV = prevEnv
      })

      // 1. V2-19: miolo_db_make_filter handles contains:"true" and array operators safely
      const [whereContainsTrue, valsContainsTrue] = miolo_db_make_filter(
        { description: "true" },
        { description: { alias: "t.description", contains: true } },
        { fields: ["description"] }
      )
      assert.strictEqual(whereContainsTrue, " WHERE t.description ILIKE $1 ESCAPE '\\'")
      assert.deepStrictEqual(valsContainsTrue, ["%true%"])

      const [whereNotIn, valsNotIn] = miolo_db_make_filter(
        { status: ["deleted", "archived"] },
        { status: { op: "!=" } },
        { fields: ["status"] }
      )
      assert.strictEqual(whereNotIn, " WHERE status NOT IN ($1:csv)")
      assert.deepStrictEqual(valsNotIn, [["deleted", "archived"]])

      assert.throws(
        () =>
          miolo_db_make_filter({ count: [1, 2] }, { count: { op: ">" } }, { fields: ["count"] }),
        /Array value is not supported/
      )
      assert.throws(
        () =>
          miolo_db_make_filter(
            { description: ["a"] },
            { description: { contains: true } },
            { fields: ["description"] }
          ),
        /Non-scalar value not allowed/
      )

      // 2. V2-10: CRUD update/delete require scalar id + id column, strip created_by on update;
      //    Queries reject GET without query string when inputSchema has required fields & hide output errors in prod
      const logger = makeLogger()
      const app = new Koa()
      let lastUpdatedParams = null
      let deleteCalls = 0
      const models = {
        todo: {
          fields: ["id", "title", "created_by", "last_update_by"],
          update: async (params) => {
            lastUpdatedParams = params
            return 1
          },
          delete: async () => {
            deleteCalls += 1
            return 1
          },
          insert: async (params) => params
        },
        no_id_table: {
          fields: ["code", "label"],
          update: async () => {
            throw new Error("should never execute update on table without id")
          },
          delete: async () => {
            throw new Error("should never execute delete on table without id")
          }
        }
      }
      app.context.miolo = {
        logger,
        db: { get_model: async (name) => models[name] }
      }
      app.use(bodyParser())
      app.use(async (ctx, next) => {
        ctx.session = { authenticated: true, user: { id: 42 } }
        await next()
      })

      const router = new Router()
      attachCrudRoutes(
        router,
        [
          {
            prefix: "/crud",
            routes: [
              {
                name: "todo",
                url: "todo",
                mode: "rw",
                auth: { require: true, action: "error", error_code: 401 },
                useUserFields: {
                  use: true,
                  fieldNames: { created_by: "created_by", last_update_by: "last_update_by" }
                }
              },
              {
                name: "no_id_table",
                url: "no_id_table",
                mode: "rw",
                auth: { require: true, action: "error", error_code: 401 },
                useUserFields: { use: false, fieldNames: {} }
              }
            ]
          }
        ],
        logger
      )

      let reqCallbackRan = false
      attachQueriesRoutes(
        router,
        [
          {
            prefix: "/api",
            routes: [
              {
                url: "/req",
                method: "GET",
                auth: { require: false },
                schema: {
                  input: Joi.object({ id: Joi.number().integer().required() })
                },
                callback: async () => {
                  reqCallbackRan = true
                  return { ok: true, data: { hit: true } }
                }
              },
              {
                url: "/bad-out",
                method: "GET",
                auth: { require: false },
                schema: {
                  output: Joi.object({ count: Joi.number().required() })
                },
                callback: async () => ({ ok: true, data: { secret_leak: "hidden", count: "nope" } })
              }
            ]
          }
        ],
        logger
      )
      app.use(router.routes())

      const srv = http.createServer(app.callback())
      await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve))
      const baseUrl = `http://127.0.0.1:${srv.address().port}`
      t.after(() => new Promise((resolve) => srv.close(resolve)))

      // CRUD update without id -> 400
      assert.strictEqual(
        (
          await fetch(`${baseUrl}/crud/todo/update`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ title: "no id" })
          })
        ).status,
        400
      )

      // CRUD delete on table without id column -> 400
      assert.strictEqual(
        (
          await fetch(`${baseUrl}/crud/no_id_table/delete`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ id: 1 })
          })
        ).status,
        400
      )
      assert.strictEqual(deleteCalls, 0)

      // CRUD update strips created_by and sets last_update_by
      const updRes = await fetch(`${baseUrl}/crud/todo/update`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: 5, title: "ok", created_by: 999 })
      })
      assert.strictEqual(updRes.status, 200)
      assert.strictEqual(lastUpdatedParams.created_by, undefined)
      assert.strictEqual(lastUpdatedParams.last_update_by, 42)

      // Queries GET without '?' must NOT bypass required Joi.object inputSchema
      const missingParamRes = await fetch(`${baseUrl}/api/req`)
      assert.strictEqual(missingParamRes.status, 400)
      assert.strictEqual(reqCallbackRan, false)

      // Queries output validation failure returns 500 and hides details in prod
      process.env.NODE_ENV = "production"
      const badOutRes = await fetch(`${baseUrl}/api/bad-out`)
      assert.strictEqual(badOutRes.status, 500)
      const badOutJson = await badOutRes.json()
      assert.strictEqual(badOutJson.error, "Internal Server Error")
      assert.ok(!JSON.stringify(badOutJson).includes("secret_leak"))

      // 3. V2-20: SSR context strips sensitive user fields; SSR middleware blocks POST and sets no-store + Vary
      const buildCtx = ssr_context_builder_make({}, {})
      const built = buildCtx(
        {
          session: {
            authenticated: true,
            user: {
              id: 7,
              username: "alice",
              password: "hashed-secret",
              salt: "s",
              totp_secret: "TOTP"
            }
          }
        },
        {},
        {}
      )
      assert.deepStrictEqual(built.user, { id: 7, username: "alice" })

      const ssrApp = new Koa()
      ssrApp.context.miolo = { logger: { ...makeLogger(), level: "debug" } }
      await init_ssr_render_middleware(
        ssrApp,
        {
          http: { hostname: "internal.host", port: 8001, catcher_url: "/sys/jserror" },
          auth: { passport: { local_url_login: "/login", local_url_logout: "/logout" } },
          socket: { enabled: false },
          build: { html: "", client: "", ssr: {} }
        },
        async () => "<div>ok</div>"
      )
      const ssrSrv = http.createServer(ssrApp.callback())
      await new Promise((resolve) => ssrSrv.listen(0, "127.0.0.1", resolve))
      const ssrUrl = `http://127.0.0.1:${ssrSrv.address().port}`
      t.after(() => new Promise((resolve) => ssrSrv.close(resolve)))

      const postSsr = await fetch(`${ssrUrl}/unmatched`, { method: "POST" })
      assert.strictEqual(postSsr.status, 404)

      const getSsr = await fetch(`${ssrUrl}/`)
      assert.strictEqual(getSsr.status, 200)
      assert.ok((getSsr.headers.get("cache-control") || "").includes("no-store"))
      assert.ok((getSsr.headers.get("vary") || "").toLowerCase().includes("cookie"))
      const htmlBody = await getSsr.text()
      assert.ok(!htmlBody.includes("internal.host"), "prod SSR config must omit internal hostname")
    }
  )

  await suite.test(
    "V2 Bloque 4: port validation, ipsum HTTPS check, email queue failure eviction, Nodemailer file/URL guards, cache proto-pollution guard, geoip backoff, static decoded headers, qs & Parser",
    async (t) => {
      // 1. V2-11: validatePort rejects injection/out-of-range ports
      assert.strictEqual(validatePort(8001), true)
      assert.strictEqual(validatePort("443"), true)
      assert.throws(() => validatePort("8001\nRUN evil"), /Invalid port/)
      assert.throws(() => validatePort("0"), /Invalid port/)
      assert.throws(() => validatePort("70000"), /Invalid port/)

      // 2. V2-12: ipsum_download_file rejects non-HTTPS URLs
      const ipsumResult = await new Promise((resolve) => {
        ipsum_download_file(resolve, "http://127.0.0.1/evil", makeLogger())
      })
      assert.strictEqual(ipsumResult, "")

      // 3. V2-13: EMAIL_QUEUE retries bounded and evicts permanently failed entries
      for (const k of Object.keys(EMAIL_QUEUE)) delete EMAIL_QUEUE[k]
      const queued = email_queue_an_email({
        from: "a@example.com",
        to: "b@example.com",
        subject: "test",
        text: "body"
      })
      assert.strictEqual(queued.ok, true)
      const popped1 = email_queue_pop_pendings()
      assert.strictEqual(popped1.length, 1)
      email_queue_handle_failure(popped1[0].ids)
      email_queue_handle_failure(popped1[0].ids)
      email_queue_handle_failure(popped1[0].ids)
      assert.strictEqual(EMAIL_QUEUE[queued.id], undefined)
      email_queue_remove_ids([queued.id])

      // 4. V2-21: Nodemailer disables local file & URL access by default
      const mailDefaults = make_config_defaults().mail.options
      assert.strictEqual(mailDefaults.disableFileAccess, true)
      assert.strictEqual(mailDefaults.disableUrlAccess, true)

      // 5. V2-21: get_cache_versions skips __proto__ keys (no prototype pollution)
      const cache = init_context_cache(
        { cache: { default: { type: "memory", version: 1, clean: false } } },
        makeLogger()
      )
      await cache.init()
      t.after(() => cache.close())
      await cache.set_cache_version("__proto__", "pollutedV2", 999)
      await cache.set_cache_version("ssr", "safeKey", 123)
      const allVersions = await cache.get_cache_versions()
      assert.strictEqual({}.pollutedV2, undefined)
      assert.deepStrictEqual(allVersions, { ssr: { safeKey: 123 } })

      // 6. V2-21: geoip treats RFC1918 private IPs as local and handles missing DB gracefully
      assert.deepStrictEqual(geoip_localize_ip("10.0.0.5", {}, makeLogger()), {
        local: true,
        country: "",
        city: ""
      })
      assert.deepStrictEqual(geoip_localize_ip("192.168.1.50", {}, makeLogger()), {
        local: true,
        country: "",
        city: ""
      })
      const geoLogger = makeLogger()
      assert.deepStrictEqual(
        geoip_localize_ip("8.8.8.8", { db: "/nonexistent/GeoLite2.mmdb" }, geoLogger),
        { country: "", city: "" }
      )
      assert.strictEqual(geoLogger.logs.error.length, 0)

      // 7. V2-24: static header matching decodes percent-encoded paths (e.g. /%73w.js -> /sw.js)
      const staticApp = new Koa()
      staticApp.context.miolo = { logger: makeLogger() }
      init_static_middleware(staticApp, {
        headers: { "/sw.js": { "Cache-Control": "no-store" } }
      })
      staticApp.use((ctx) => {
        ctx.body = "ok"
      })
      const staticSrv = http.createServer(staticApp.callback())
      await new Promise((resolve) => staticSrv.listen(0, "127.0.0.1", resolve))
      const staticUrl = `http://127.0.0.1:${staticSrv.address().port}`
      t.after(() => new Promise((resolve) => staticSrv.close(resolve)))
      const swRes = await fetch(`${staticUrl}/%73w.js`)
      assert.strictEqual(swRes.headers.get("cache-control"), "no-store")

      // 8. V2-24: query_string_to_json & Parser edge cases
      const qsParsed = query_string_to_json("/x?a=%20%20&b=Infinity&c=0x10&d=42")
      assert.strictEqual(qsParsed.a, "  ")
      assert.strictEqual(qsParsed.b, "Infinity")
      assert.strictEqual(qsParsed.c, "0x10")
      assert.strictEqual(qsParsed.d, 42)

      const p = new Parser()
      assert.strictEqual(p.parse_field_str({}, "toString", false, "fallback"), "fallback")
      assert.throws(() => p.parse_value_str({ toString: 1 }, true), Error)
    }
  )

  await suite.test(
    "Rate-limit warn logging, API 404/405 without SSR fallback, scanner probe interception, and auto-ban",
    async (t) => {
      // 1. Scanner probe path detection (including percent-encoded paths) & benign exclusions
      for (const probe of [
        "/wp-login.php",
        "/wp-admin/install.php",
        "/.git/config",
        "/%2egit/config",
        "/.env",
        "/.env.production",
        "/phpmyadmin/index.php",
        "/config.php",
        "/config.json",
        "/cgi-bin/test.cgi",
        "/actuator/env"
      ]) {
        assert.strictEqual(is_scanner_probe_path(probe), true, `expected probe: ${probe}`)
      }
      for (const benign of [
        "/",
        "/security",
        "/config",
        "/todos/123",
        "/favicon.ico",
        "/robots.txt",
        "/manifest.json",
        "/sw.js",
        "/apple-touch-icon-180x180.png",
        "/.well-known/acme-challenge/token123"
      ]) {
        assert.strictEqual(is_scanner_probe_path(benign), false, `expected benign: ${benign}`)
      }

      // 2. End-to-end HTTP test: logs on 429/403, API 404/405, scanner probes, autoban, auth & whitelist exemptions
      const logger = makeLogger()
      const app = new Koa()
      app.context.miolo = { logger }
      init_catcher_middleware(app)
      init_headers_middleware(app, { proxy: true, maxIpsCount: 1, csrf: false })
      init_rate_limit_middleware(
        app,
        {
          max: 5,
          duration: 60000,
          whitelist_ips: ["198.51.100.1"],
          ipsum_folder: "/nonexistent-ipsum-dir-for-test",
          auth: { max: 2, duration: 60000 },
          autoban: { enabled: true, maxStrikes: 3, windowMs: 60000, banDuration: 60000 }
        },
        ["/login"]
      )

      // Simulate optional authenticated session via test header
      app.use(async (ctx, next) => {
        if (ctx.headers["x-test-authed"] === "1") {
          ctx.session = { authenticated: true, user: { id: 1 } }
        }
        await next()
      })

      init_router(app, {
        queries: [
          {
            prefix: "api",
            routes: [
              {
                method: "POST",
                url: "/only-post",
                auth: { require: false },
                callback: async () => ({ ok: true, data: { posted: true } })
              }
            ]
          }
        ]
      })

      // Simulated SSR catch-all
      let ssrHits = 0
      app.use((ctx) => {
        ssrHits += 1
        ctx.body = { ssr: true, path: ctx.path }
      })

      const server = http.createServer(app.callback())
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
      const baseUrl = `http://127.0.0.1:${server.address().port}`
      t.after(() => new Promise((resolve) => server.close(resolve)))

      // Normal SPA route reaches SSR
      const spaRes = await fetch(`${baseUrl}/security`, {
        headers: { "x-forwarded-for": "203.0.113.10" }
      })
      assert.strictEqual(spaRes.status, 200)
      assert.strictEqual(ssrHits, 1)

      // Attacker IP: strike 1 (probe .php -> 404, no SSR), strike 2 (GET /api/only-post -> 405),
      // strike 3 (GET /api/missing -> 404) -> auto-banned -> subsequent GET / returns 403!
      const botIp = "203.0.113.99"
      const s1 = await fetch(`${baseUrl}/wp-login.php`, {
        headers: { "x-forwarded-for": botIp }
      })
      assert.strictEqual(s1.status, 404)
      assert.strictEqual(ssrHits, 1, "scanner probe must NOT invoke SSR")

      const s2 = await fetch(`${baseUrl}/api/only-post`, {
        headers: { "x-forwarded-for": botIp }
      })
      assert.strictEqual(s2.status, 405)
      assert.ok((s2.headers.get("allow") || "").includes("POST"))
      assert.strictEqual(ssrHits, 1, "API 405 must NOT invoke SSR")

      const s3 = await fetch(`${baseUrl}/api/nonexistent`, {
        headers: { "x-forwarded-for": botIp }
      })
      assert.strictEqual(s3.status, 404)
      assert.strictEqual(ssrHits, 1, "API 404 must NOT invoke SSR")

      // Bot is now auto-banned -> even valid SPA path /security returns 403
      const bannedRes = await fetch(`${baseUrl}/security`, {
        headers: { "x-forwarded-for": botIp }
      })
      assert.strictEqual(bannedRes.status, 403)
      assert.strictEqual(app.context.miolo.autoban.isBanned(botIp), true)
      assert.ok(
        logger.logs.warn.some((m) => m.includes("Auto-banned") && m.includes(botIp)),
        "auto-ban must log a warn message"
      )

      // Unbanning restores access
      app.context.miolo.autoban.unban(botIp)
      const afterUnban = await fetch(`${baseUrl}/security`, {
        headers: { "x-forwarded-for": botIp }
      })
      assert.strictEqual(afterUnban.status, 200)

      // Authenticated user hitting /api/missing 4 times gets 404 but is NEVER auto-banned
      const authedIp = "203.0.113.20"
      for (let i = 0; i < 4; i++) {
        const res = await fetch(`${baseUrl}/api/old-pwa-route`, {
          headers: { "x-forwarded-for": authedIp, "x-test-authed": "1" }
        })
        assert.strictEqual(res.status, 404)
      }
      assert.strictEqual(app.context.miolo.autoban.isBanned(authedIp), false)

      // Whitelisted IP hitting probes is NEVER auto-banned
      const whiteIp = "198.51.100.1"
      for (let i = 0; i < 4; i++) {
        const res = await fetch(`${baseUrl}/wp-login.php`, {
          headers: { "x-forwarded-for": whiteIp }
        })
        assert.strictEqual(res.status, 404)
      }
      assert.strictEqual(app.context.miolo.autoban.isBanned(whiteIp), false)

      // General rate limit (max=5) logs warn on 429
      const spamIp = "203.0.113.77"
      for (let i = 0; i < 5; i++) {
        await fetch(`${baseUrl}/security`, { headers: { "x-forwarded-for": spamIp } })
      }
      const limited429 = await fetch(`${baseUrl}/security`, {
        headers: { "x-forwarded-for": spamIp }
      })
      assert.strictEqual(limited429.status, 429)
      assert.ok(
        logger.logs.warn.some((m) => m.includes("Rate limit exceeded (429)") && m.includes(spamIp)),
        "general 429 must log a warn message"
      )

      // Auth brute-force rate limit (max=2) logs warn on 429
      const bfIp = "203.0.113.88"
      await fetch(`${baseUrl}/login`, { method: "POST", headers: { "x-forwarded-for": bfIp } })
      await fetch(`${baseUrl}/login`, { method: "POST", headers: { "x-forwarded-for": bfIp } })
      const bf429 = await fetch(`${baseUrl}/login`, {
        method: "POST",
        headers: { "x-forwarded-for": bfIp }
      })
      assert.strictEqual(bf429.status, 429)
      assert.ok(
        logger.logs.warn.some(
          (m) => m.includes("Brute-force rate limit exceeded (429)") && m.includes(bfIp)
        ),
        "auth 429 must log a warn message"
      )
    }
  )
})
