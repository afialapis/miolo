import { useCallback, useMemo } from "react"

const SSR_CACHE_PREFIX = "ssr-cache-"

const _makeSerializable = (obj) => {
  try {
    return JSON.parse(JSON.stringify(obj))
  } catch (_) {
    return obj
  }
}

export function buildSsrCacheKey(name, userId = undefined) {
  const scope = userId !== undefined && userId !== null ? `u${userId}` : "anon"
  return `${SSR_CACHE_PREFIX}${scope}-${name}`
}

export async function clearSsrCache() {
  if (typeof window === "undefined") {
    return
  }
  try {
    const { keys, del } = await import("idb-keyval")
    const allKeys = await keys()
    const ssrKeys = allKeys.filter((k) => typeof k === "string" && k.startsWith(SSR_CACHE_PREFIX))
    await Promise.all(ssrKeys.map((k) => del(k)))
  } catch (_) {
    // Ignore IndexedDB errors (e.g. private browsing restrictions)
  }
}

export default function useIndexedDb(
  name,
  logger,
  cache,
  ttl,
  paramsKey = undefined,
  userId = undefined
) {
  const cacheKey = useMemo(() => buildSsrCacheKey(name, userId), [name, userId])

  const cacheInvalidate = useCallback(async () => {
    if (typeof window !== "undefined") {
      const { del } = await import("idb-keyval")
      await del(cacheKey)
    }
  }, [cacheKey])

  const cacheSet = useCallback(
    async (data) => {
      if (cache === true) {
        if (typeof window !== "undefined") {
          try {
            const { set } = await import("idb-keyval")
            await set(cacheKey, {
              data: _makeSerializable(data),
              ts: Date.now(),
              paramsKey
            })
          } catch (err) {
            logger.error(`[miolo-react][ssr][${name}] error setting cache for ${name}: ${err}`)
          }
        }
      }
    },
    [logger, cache, cacheKey, name, paramsKey]
  )

  const cacheGet = useCallback(async () => {
    if (cache === true) {
      if (typeof window !== "undefined") {
        try {
          const { get } = await import("idb-keyval")
          const cached = await get(cacheKey)
          if (cached && cached.data !== undefined) {
            if (cached.paramsKey !== paramsKey) {
              return [null, false]
            }
            const expired = ttl !== undefined && Date.now() - cached.ts > ttl * 1000
            return [cached.data, expired, cached.ts]
          }
        } catch (err) {
          logger.error(`[miolo-react][ssr][${name}] error getting cache for ${name}: ${err}`)
        }
      }
    }
    return [null, false]
  }, [logger, cache, cacheKey, name, ttl, paramsKey])

  return {
    cacheInvalidate,
    cacheSet,
    cacheGet
  }
}
