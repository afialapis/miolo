import assert from "node:assert/strict"
import http from "node:http"
import test from "node:test"
import Router from "@koa/router"

import { init_socket } from "../src/engines/socket/index.mjs"
import { init_context_cache } from "../src/middleware/context/cache/index.mjs"
import { init_context_ssr } from "../src/middleware/context/ssr.mjs"
import attachQueriesRoutes from "../src/middleware/routes/router/queries/attachQueriesRoutes.mjs"
import { miolo_cron } from "../src/server-cron.mjs"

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

const makeMemoryConfig = (overrides = {}) => ({
  cache: {
    default: {
      type: "memory",
      version: 1,
      clean: false
    },
    custom: {
      ssr: { type: "memory", namespace: "test-ssr" },
      internal: { type: "memory", namespace: "test-internal" }
    }
  },
  socket: {
    enabled: true,
    userRooms: true,
    ssr: {
      enabled: true,
      namespace: "ssr"
    }
  },
  ...overrides
})

test("miolo cache, socket SSR, ssr.invalidate and queries before", async (suite) => {
  await suite.test("cache versions: composite keys with colons and filtered lookups", async (t) => {
    const logger = makeLogger()
    const config = makeMemoryConfig()
    const cache = init_context_cache(config, logger)
    await cache.init()

    t.after(async () => {
      await cache.close()
    })

    await cache.set_cache_version("ssr", "season_team:1:12", 1001)
    await cache.set_cache_version("ssr", "league:42:standings", 1002)
    await cache.set_cache_version("ssr", "todos", 1003)
    await cache.set_cache_version("other", "club:9:members", 2001)

    await t.test("get_cache_version returns numeric version or undefined", async () => {
      assert.strictEqual(await cache.get_cache_version("ssr", "season_team:1:12"), 1001)
      assert.strictEqual(await cache.get_cache_version("ssr", "missing:key"), undefined)
    })

    await t.test(
      "get_cache_versions(name, keys) returns only requested existing keys",
      async () => {
        const res = await cache.get_cache_versions("ssr", [
          "season_team:1:12",
          "todos",
          "does:not:exist"
        ])
        assert.deepStrictEqual(res, {
          "season_team:1:12": 1001,
          todos: 1003
        })

        assert.deepStrictEqual(await cache.get_cache_versions("ssr", []), {})
      }
    )

    await t.test(
      "get_cache_versions(name) returns all keys in namespace preserving colons",
      async () => {
        const res = await cache.get_cache_versions("ssr")
        assert.deepStrictEqual(res, {
          "season_team:1:12": 1001,
          "league:42:standings": 1002,
          todos: 1003
        })
      }
    )

    await t.test("get_cache_versions() legacy returns nested map preserving colons", async () => {
      const res = await cache.get_cache_versions()
      assert.deepStrictEqual(res, {
        ssr: {
          "season_team:1:12": 1001,
          "league:42:standings": 1002,
          todos: 1003
        },
        other: {
          "club:9:members": 2001
        }
      })
    })
  })

  await suite.test("cache operations: version option and items_unset", async (t) => {
    const logger = makeLogger()
    const config = makeMemoryConfig()
    const cache = init_context_cache(config, logger)
    await cache.init()

    t.after(async () => {
      await cache.close()
    })

    await t.test(
      "item_get_or_set_json with { version: false } does not write versions:*",
      async () => {
        const val = await cache.item_get_or_set_json(
          "internal",
          "user:5:prefs",
          async () => ({ theme: "dark" }),
          { version: false }
        )
        assert.deepStrictEqual(val, { theme: "dark" })
        assert.strictEqual(await cache.get_cache_version("internal", "user:5:prefs"), undefined)
      }
    )

    await t.test("item_unset with { version: false } does not write versions:*", async () => {
      await cache.item_unset("internal", "user:5:prefs", { version: false })
      assert.strictEqual(await cache.get_cache_version("internal", "user:5:prefs"), undefined)
    })

    await t.test("item_unset with default options writes versions:*", async () => {
      await cache.item_get_or_set("ssr", "todos", async () => "list")
      const v1 = await cache.get_cache_version("ssr", "todos")
      assert.strictEqual(typeof v1, "number")

      await new Promise((r) => setTimeout(r, 5))
      await cache.item_unset("ssr", "todos")
      const v2 = await cache.get_cache_version("ssr", "todos")
      assert.strictEqual(typeof v2, "number")
      assert.ok(v2 >= v1)
    })

    await t.test("items_unset removes multiple keys and respects { version: false }", async () => {
      await cache.item_get_or_set("internal", "k:1", async () => "a", { version: false })
      await cache.item_get_or_set("internal", "k:2", async () => "b", { version: false })

      await cache.items_unset("internal", ["k:1", "k:2"], { version: false })

      const rawCache = await cache.get_cache("internal")
      assert.strictEqual(await rawCache.hasItem("k:1"), false)
      assert.strictEqual(await rawCache.hasItem("k:2"), false)
      assert.strictEqual(await cache.get_cache_version("internal", "k:1"), undefined)
      assert.strictEqual(await cache.get_cache_version("internal", "k:2"), undefined)
    })
  })

  await suite.test("socket SSR: ssr-versions filtering and emitSsrRefresh targets", async (t) => {
    const logger = makeLogger()
    const config = makeMemoryConfig()
    const cache = init_context_cache(config, logger)
    await cache.init()

    const httpServer = http.createServer()
    const app = {
      http: { server: httpServer },
      context: {
        miolo: { logger, cache }
      }
    }

    init_socket(app, config.socket)
    const io = app.context.miolo.io

    t.after(async () => {
      await io.close()
      httpServer.close()
      await cache.close()
    })

    await cache.set_cache_version("ssr", "club:1", 5001)
    await cache.set_cache_version("ssr", "club:2", 5002)

    await t.test(
      "ssr-versions socket event filters by requested keys and supports legacy no-args",
      async () => {
        const emitted = []
        const handlers = {}
        const fakeSocket = {
          id: "sock-test-1",
          on: (event, fn) => {
            handlers[event] = fn
          },
          emit: (event, payload) => {
            emitted.push({ event, payload })
          },
          join: () => {},
          leave: () => {}
        }

        const [onConnection] = io.of("/").listeners("connection")
        assert.strictEqual(typeof onConnection, "function")
        onConnection(fakeSocket)
        assert.strictEqual(typeof handlers["ssr-versions"], "function")

        await handlers["ssr-versions"](["club:1", "missing"])
        assert.deepStrictEqual(emitted[0], {
          event: "ssr-versions",
          payload: { "club:1": 5001 }
        })

        await handlers["ssr-versions"]()
        assert.deepStrictEqual(emitted[1], {
          event: "ssr-versions",
          payload: { "club:1": 5001, "club:2": 5002 }
        })
      }
    )

    await t.test(
      "emitSsrRefresh routes to ssr:name, userIds, rooms, and skips empty explicit targets",
      async () => {
        const emitted = []
        const origTo = io.to.bind(io)
        io.to = (rooms) => ({
          emit: (event, payload) => {
            emitted.push({ rooms, event, payload })
          }
        })

        const ctx = {
          request: { headers: { "x-socket-id": "sock-origin" } },
          miolo: app.context.miolo
        }

        // Default target: ssr:<name>
        await io.emitSsrRefresh(ctx, "todos", { excludeCurrent: true })
        assert.deepStrictEqual(emitted.at(-1), {
          rooms: "ssr:todos",
          event: "ssr-refresh",
          payload: { name: "todos", lazy: false, exclude_socket_id: "sock-origin" }
        })

        // Explicit userIds
        await io.emitSsrRefresh(ctx, "seasonTeams-1", {
          lazy: true,
          excludeCurrent: true,
          userIds: [1, 2, 1, null, undefined, ""]
        })
        assert.deepStrictEqual(emitted.at(-1), {
          rooms: ["user_1", "user_2"],
          event: "ssr-refresh",
          payload: { name: "seasonTeams-1", lazy: true, exclude_socket_id: "sock-origin" }
        })

        // Explicit userIds + rooms combined
        await io.emitSsrRefresh(ctx, "league-42", {
          userIds: [7],
          rooms: ["club_42", "user_7"]
        })
        assert.deepStrictEqual(emitted.at(-1), {
          rooms: ["user_7", "club_42"],
          event: "ssr-refresh",
          payload: { name: "league-42", lazy: false }
        })

        // Empty explicit userIds MUST NOT broadcast to ssr:<name>
        const countBefore = emitted.length
        await io.emitSsrRefresh(ctx, "todos", { userIds: [] })
        assert.strictEqual(emitted.length, countBefore)

        io.to = origTo
      }
    )

    await t.test("emitSsrRefresh warns when userIds is used with userRooms disabled", async () => {
      const warnLogger = makeLogger()
      const noUserRoomsHttp = http.createServer()
      const noUserRoomsApp = {
        http: { server: noUserRoomsHttp },
        context: { miolo: { logger: warnLogger, cache } }
      }
      init_socket(noUserRoomsApp, {
        enabled: true,
        userRooms: false,
        ssr: { enabled: true, namespace: "ssr" }
      })

      const localIo = noUserRoomsApp.context.miolo.io
      localIo.to = () => ({ emit: () => {} })

      await localIo.emitSsrRefresh({ miolo: noUserRoomsApp.context.miolo }, "todos", {
        userIds: [1]
      })

      assert.ok(
        warnLogger.logs.warn.some((m) =>
          m.includes("emitSsrRefresh called with userIds but socket.userRooms is not enabled")
        )
      )

      await localIo.close()
      noUserRoomsHttp.close()
    })
  })

  await suite.test(
    "ctx.miolo.ssr.invalidate works with io and in miolo_cron without io",
    async (t) => {
      await t.test("with io: updates cache version and calls io.emitSsrRefresh", async () => {
        const logger = makeLogger()
        const config = makeMemoryConfig()
        const cache = init_context_cache(config, logger)
        await cache.init()

        try {
          const ssr = init_context_ssr(config, cache, logger)
          const calls = []
          const ctx = {
            miolo: {
              cache,
              ssr,
              io: {
                emitSsrRefresh: async (_ctx, name, opts) => {
                  calls.push({ name, opts })
                }
              }
            }
          }

          await ssr.invalidate(ctx, ["todos", "season_team:1:12"], {
            lazy: true,
            excludeCurrent: true,
            userIds: [10, 20]
          })

          assert.strictEqual(typeof (await cache.get_cache_version("ssr", "todos")), "number")
          assert.strictEqual(
            typeof (await cache.get_cache_version("ssr", "season_team:1:12")),
            "number"
          )
          assert.deepStrictEqual(calls, [
            {
              name: "todos",
              opts: {
                lazy: true,
                excludeCurrent: true,
                onlyCurrent: false,
                userIds: [10, 20],
                rooms: undefined
              }
            },
            {
              name: "season_team:1:12",
              opts: {
                lazy: true,
                excludeCurrent: true,
                onlyCurrent: false,
                userIds: [10, 20],
                rooms: undefined
              }
            }
          ])
        } finally {
          await cache.close()
        }
      })

      await t.test("in miolo_cron (without io): updates version without throwing", async () => {
        const cronApp = await miolo_cron(() => ({
          cache: {
            default: { type: "memory", version: 1, clean: false }
          },
          socket: {
            enabled: false,
            ssr: { enabled: true, namespace: "ssr" }
          },
          log: {
            console: { enabled: false },
            file: { enabled: false },
            mail: { enabled: false }
          }
        }))

        try {
          assert.strictEqual(cronApp.context.miolo.io, undefined)
          assert.strictEqual(typeof cronApp.context.miolo.ssr.invalidate, "function")

          await cronApp.context.miolo.ssr.invalidate(cronApp.context, "cron_key:1:2", {
            userIds: [99]
          })

          const v = await cronApp.context.miolo.cache.get_cache_version("ssr", "cron_key:1:2")
          assert.strictEqual(typeof v, "number")
        } finally {
          await cronApp.context.miolo.cache.close()
        }
      })
    }
  )

  await suite.test(
    "attachQueriesRoutes reports the actual failed before callback name",
    async () => {
      const logger = makeLogger()
      const router = new Router()

      const passBefore = async () => true
      const denyClubAccess = async () => false

      attachQueriesRoutes(
        router,
        [
          {
            prefix: "api",
            routes: [
              {
                url: "array-named",
                method: "POST",
                auth: { require: false },
                before: [passBefore, denyClubAccess],
                callback: async () => ({ ok: true })
              },
              {
                url: "array-anon",
                method: "POST",
                auth: { require: false },
                before: [passBefore, async () => false],
                callback: async () => ({ ok: true })
              },
              {
                url: "single-named",
                method: "POST",
                auth: { require: false },
                before: denyClubAccess,
                callback: async () => ({ ok: true })
              }
            ]
          }
        ],
        logger
      )

      const invokeRoute = async (routePath) => {
        const layer = router.stack.find((l) => l.path === routePath)
        assert.ok(layer, `Route ${routePath} should exist`)
        const ctx = {
          request: { url: routePath, body: {} },
          miolo: { logger },
          body: undefined
        }
        await layer.stack[0](ctx)
        return ctx.body
      }

      const resArrayNamed = await invokeRoute("/api/array-named")
      assert.deepStrictEqual(resArrayNamed, {
        ok: false,
        error: "Route was aborted by a <before> callback (denyClubAccess)"
      })

      const resArrayAnon = await invokeRoute("/api/array-anon")
      assert.deepStrictEqual(resArrayAnon, {
        ok: false,
        error: "Route was aborted by a <before> callback (anonymous)"
      })

      const resSingleNamed = await invokeRoute("/api/single-named")
      assert.deepStrictEqual(resSingleNamed, {
        ok: false,
        error: "Route was aborted by a <before> callback (denyClubAccess)"
      })
    }
  )
})
