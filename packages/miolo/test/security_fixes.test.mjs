import assert from "node:assert/strict"
import http from "node:http"
import test from "node:test"
import { bodyParser } from "@koa/bodyparser"
import Router from "@koa/router"
import Koa from "koa"
import passport from "koa-passport"
import { io as ioClient } from "socket.io-client"

import { ipsum_set_ips } from "../src/engines/cron/ipsum.mjs"
import { init_socket } from "../src/engines/socket/index.mjs"
import { init_passport_auth_middleware } from "../src/middleware/auth/passport/index.mjs"
import { init_context_cache } from "../src/middleware/context/cache/index.mjs"
import { init_catcher_middleware } from "../src/middleware/http/catcher.mjs"
import { CUSTOM_BLACKLIST_IPS } from "../src/middleware/http/custom_blacklist.mjs"
import { get_client_ip, normalize_ip } from "../src/middleware/http/ip.mjs"
import { init_rate_limit_middleware } from "../src/middleware/http/ratelimit.mjs"
import { init_route_catch_js_error } from "../src/middleware/routes/catch_js_error.mjs"
import attachCrudRoutes from "../src/middleware/routes/router/crud/attachCrudRoutes.mjs"
import attachQueriesRoutes from "../src/middleware/routes/router/queries/attachQueriesRoutes.mjs"
import { ssr_html_renderer_make } from "../src/middleware/ssr/html.mjs"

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

      // With app.proxy = true, ctx.ips / x-real-ip is honored
      const proxiedCtx = {
        app: { proxy: true },
        ip: "127.0.0.1",
        ips: ["203.0.113.9", "10.0.0.1"],
        headers: { "x-real-ip": "203.0.113.9" }
      }
      assert.strictEqual(get_client_ip(proxiedCtx), "203.0.113.9")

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
})
