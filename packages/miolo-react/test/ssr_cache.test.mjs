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
    }
  }
})

// Minimal React hook shim to exercise useIndexedDb and useSsrDataOrReload in Node
const effects = []
mock.module("react", {
  exports: {
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
    useRef: (initial) => ({ current: initial }),
    useState: (initial) => {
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

const { default: useIndexedDb } = await import("../src/ssr/useIndexedDb.mjs")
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
    idbStore.set("ssr-cache-legacyKey", { data: [1, 2, 3], ts: Date.now() })
    const dbLegacyMatch = useIndexedDb("legacyKey", logger, true, 60, undefined)
    const [legacyData] = await dbLegacyMatch.cacheGet()
    assert.deepStrictEqual(legacyData, [1, 2, 3])

    // Legacy entry without paramsKey misses when current paramsKey is defined
    const dbLegacyMiss = useIndexedDb("legacyKey", logger, true, 60, paramsA)
    const [legacyMiss] = await dbLegacyMiss.cacheGet()
    assert.strictEqual(legacyMiss, null)
  })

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
})
