import assert from "node:assert/strict"
import test, { mock } from "node:test"

const idbStore = new Map()

mock.module("idb-keyval", {
  exports: {
    get: async (key) => idbStore.get(key),
    set: async (key, val) => {
      idbStore.set(key, val)
    },
    del: async (key) => {
      idbStore.delete(key)
    },
    keys: async () => Array.from(idbStore.keys())
  }
})

// Minimal React hook shim to exercise useIndexedDb and useSsrDataOrReload in Node
const effects = []
let stateStore = null
let stateCursor = 0
mock.module("react", {
  exports: {
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
    useRef: (initial) => ({ current: initial }),
    useState: (initial) => {
      if (stateStore) {
        const idx = stateCursor++
        if (!(idx in stateStore)) {
          stateStore[idx] = typeof initial === "function" ? initial() : initial
        }
        return [
          stateStore[idx],
          (next) => {
            stateStore[idx] = typeof next === "function" ? next(stateStore[idx]) : next
          }
        ]
      }
      let value = typeof initial === "function" ? initial() : initial
      return [
        value,
        (next) => {
          value = typeof next === "function" ? next(value) : next
        }
      ]
    },
    useEffect: (fn) => {
      effects.push(fn)
    }
  }
})

const { default: useIndexedDb, clearSsrCache } = await import("../src/ssr/useIndexedDb.mjs")
const { useSsrDataOrReload } = await import("../src/ssr/useSsrDataOrReload.mjs")

const logger = {
  verbose: () => {},
  info: () => {},
  warn: () => {},
  error: () => {}
}

test("miolo-react SSR cache improvements", async (t) => {
  const prevWindow = globalThis.window
  const prevDocument = globalThis.document
  const windowListeners = new Map()
  const documentListeners = new Map()
  globalThis.window = {
    history: {
      pushState: () => {},
      replaceState: () => {}
    },
    addEventListener: (ev, fn) => {
      if (!windowListeners.has(ev)) windowListeners.set(ev, new Set())
      windowListeners.get(ev).add(fn)
    },
    removeEventListener: (ev, fn) => {
      windowListeners.get(ev)?.delete(fn)
    },
    dispatchEvent: () => {}
  }
  globalThis.document = {
    visibilityState: "visible",
    addEventListener: (ev, fn) => {
      if (!documentListeners.has(ev)) documentListeners.set(ev, new Set())
      documentListeners.get(ev).add(fn)
    },
    removeEventListener: (ev, fn) => {
      documentListeners.get(ev)?.delete(fn)
    }
  }

  t.after(() => {
    globalThis.window = prevWindow
    globalThis.document = prevDocument
  })

  await t.test("useIndexedDb validates paramsKey and returns cache miss on mismatch", async () => {
    idbStore.clear()

    const paramsA = JSON.stringify({ clubId: 1 })
    const paramsB = JSON.stringify({ clubId: 2 })

    const dbA = useIndexedDb("seasonTeams", logger, true, 60, paramsA)
    await dbA.cacheSet([{ id: 10, name: "Team A" }])

    // Same paramsKey -> cache hit
    const [dataHit, expiredHit, tsHit] = await dbA.cacheGet()
    assert.deepStrictEqual(dataHit, [{ id: 10, name: "Team A" }])
    assert.strictEqual(expiredHit, false)
    assert.strictEqual(typeof tsHit, "number")

    // Different paramsKey for the same name -> cache miss
    const dbB = useIndexedDb("seasonTeams", logger, true, 60, paramsB)
    const [dataMiss, expiredMiss] = await dbB.cacheGet()
    assert.strictEqual(dataMiss, null)
    assert.strictEqual(expiredMiss, false)

    // Legacy entry without paramsKey matches when current paramsKey is undefined
    idbStore.set("ssr-cache-anon-legacyKey", { data: [1, 2, 3], ts: Date.now() })
    const dbLegacyMatch = useIndexedDb("legacyKey", logger, true, 60, undefined)
    const [legacyData] = await dbLegacyMatch.cacheGet()
    assert.deepStrictEqual(legacyData, [1, 2, 3])

    // Legacy entry without paramsKey misses when current paramsKey is defined
    const dbLegacyMiss = useIndexedDb("legacyKey", logger, true, 60, paramsA)
    const [legacyMiss] = await dbLegacyMiss.cacheGet()
    assert.strictEqual(legacyMiss, null)
  })

  await t.test(
    "useIndexedDb isolates cache entries per userId and clearSsrCache removes only ssr-cache-* keys",
    async () => {
      idbStore.clear()

      const dbUser1 = useIndexedDb("todos", logger, true, 60, undefined, 1)
      const dbUser2 = useIndexedDb("todos", logger, true, 60, undefined, 2)
      const dbAnon = useIndexedDb("todos", logger, true, 60, undefined, undefined)

      await dbUser1.cacheSet([{ id: 1, title: "Alice private" }])
      await dbUser2.cacheSet([{ id: 2, title: "Bob private" }])
      idbStore.set("unrelated-app-pref", { theme: "dark" })

      assert.deepStrictEqual((await dbUser1.cacheGet())[0], [{ id: 1, title: "Alice private" }])
      assert.deepStrictEqual((await dbUser2.cacheGet())[0], [{ id: 2, title: "Bob private" }])
      assert.strictEqual((await dbAnon.cacheGet())[0], null)

      await clearSsrCache()

      assert.strictEqual((await dbUser1.cacheGet())[0], null)
      assert.strictEqual((await dbUser2.cacheGet())[0], null)
      assert.deepStrictEqual(idbStore.get("unrelated-app-pref"), { theme: "dark" })
    }
  )

  await t.test(
    "useSsrDataOrReload batches concurrent ssr-versions requests into a single socket emit",
    async () => {
      idbStore.clear()
      effects.length = 0

      const emitted = []
      const socket = {
        id: "cli-sock-1",
        connected: true,
        emit: (event, payload) => {
          emitted.push({ event, payload })
        },
        on: () => {},
        off: () => {}
      }

      const miolo = {
        fetcher: { get: async () => ({ ok: true, data: [] }) },
        socket,
        logger
      }

      const names = ["clubs-1", "seasonTeams-1", "league-42", "matches-42"]
      for (const name of names) {
        // biome-ignore lint/correctness/useHookAtTopLevel: exercising hook directly with mocked React shim
        useSsrDataOrReload({}, miolo, name, {
          url: `/api/${name}`,
          cache: true
        })
      }

      // Run all mounted effects synchronously (simulating 4 hooks mounting on the same screen)
      const cleanups = []
      for (const eff of effects) {
        const cleanup = eff()
        if (typeof cleanup === "function") cleanups.push(cleanup)
      }

      // Wait for the 50ms micro-batch window to flush
      await new Promise((r) => setTimeout(r, 90))

      const versionEmits = emitted.filter((e) => e.event === "ssr-versions")
      assert.strictEqual(versionEmits.length, 1)
      assert.deepStrictEqual(versionEmits[0].payload, names)

      // Trigger window focus across all 4 hooks -> also batched into a single emit
      for (const fn of windowListeners.get("focus") || []) {
        fn()
      }
      await new Promise((r) => setTimeout(r, 90))

      const focusVersionEmits = emitted.filter((e) => e.event === "ssr-versions")
      assert.strictEqual(focusVersionEmits.length, 2)
      assert.deepStrictEqual(focusVersionEmits[1].payload, names)

      for (const cleanup of cleanups) cleanup()
      await new Promise((r) => setTimeout(r, 120))
    }
  )

  await t.test(
    "useSsrDataOrReload skips socket subscribe, ssr-versions and fetch while effect is false, and loads once effect turns true with same params",
    async () => {
      idbStore.clear()
      effects.length = 0
      windowListeners.clear()
      documentListeners.clear()
      stateStore = []

      const emitted = []
      let fetchCalls = 0
      const socket = {
        id: "cli-sock-2",
        connected: true,
        emit: (event, payload) => {
          emitted.push({ event, payload })
        },
        on: () => {},
        off: () => {}
      }

      const miolo = {
        fetcher: {
          get: async () => {
            fetchCalls++
            return { ok: true, data: [{ id: 1 }] }
          }
        },
        socket,
        logger
      }

      // Render 1: effect is false, params already present
      stateCursor = 0
      useSsrDataOrReload({}, miolo, "matches-5", {
        url: "/api/league/match/read",
        params: { filter: { id_season_team: 5 } },
        effect: () => false,
        cache: true
      })

      let cleanups = []
      for (const eff of effects) {
        const cleanup = eff()
        if (typeof cleanup === "function") cleanups.push(cleanup)
      }
      // Trigger window focus while effect is still false
      for (const fn of windowListeners.get("focus") || []) {
        fn()
      }
      await new Promise((r) => setTimeout(r, 90))

      assert.strictEqual(fetchCalls, 0)
      assert.strictEqual(emitted.length, 0)
      assert.strictEqual(idbStore.size, 0)

      for (const cleanup of cleanups) cleanup()

      // Render 2: effect flips to true with the EXACT SAME params
      effects.length = 0
      windowListeners.clear()
      documentListeners.clear()
      stateCursor = 0
      useSsrDataOrReload({}, miolo, "matches-5", {
        url: "/api/league/match/read",
        params: { filter: { id_season_team: 5 } },
        effect: () => true,
        cache: true
      })

      cleanups = []
      for (const eff of effects) {
        const cleanup = eff()
        if (typeof cleanup === "function") cleanups.push(cleanup)
      }
      await new Promise((r) => setTimeout(r, 90))

      assert.strictEqual(fetchCalls, 1)
      assert.ok(
        emitted.some((e) => e.event === "ssr-subscribe" && e.payload === "matches-5"),
        "should subscribe once effect is true"
      )
      assert.ok(
        emitted.some(
          (e) =>
            e.event === "ssr-versions" &&
            Array.isArray(e.payload) &&
            e.payload.includes("matches-5")
        ),
        "should request ssr-versions once effect is true"
      )

      for (const cleanup of cleanups) cleanup()
      stateStore = null
      await new Promise((r) => setTimeout(r, 120))
    }
  )
})
