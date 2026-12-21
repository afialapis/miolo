import { cacheiro } from "cacheiro"
import { mask_secret_id, safe_stringify_redacted } from "../../../../engines/logger/redact.mjs"
import { miolo_cacher_options_for_session } from "../../../context/cache/options.mjs"

class SessionStore {
  constructor(options, logger) {
    this.options = options
    this.logger = logger
    this._cache = undefined
    this._initPromise = undefined
  }

  async initCache() {
    if (this._cache !== undefined) {
      return this._cache
    }
    if (!this._initPromise) {
      this.logger.silly(`[session-store] Initing store`)
      this._initPromise = cacheiro(this.options)
        .then((cache) => {
          this._cache = cache
          return cache
        })
        .catch((err) => {
          this._initPromise = undefined
          throw err
        })
    }
    return await this._initPromise
  }

  async closeCache() {
    if (this._cache !== undefined) {
      this.logger.silly(`[session-store] Closing store`)
      try {
        await this._cache.close()
      } catch (error) {
        this.logger.warn(error)
      }
      this._cache = undefined
      this._initPromise = undefined
    }
  }

  // biome-ignore lint/correctness/noUnusedFunctionParameters: keep definition for koa-session store
  async get(key, maxAge, { rolling, ctx }) {
    const cache = await this.initCache()
    const jvalue = await cache.getItem(key)
    const maskedKey = mask_secret_id(key)
    try {
      const value = JSON.parse(jvalue)
      this.logger.silly(
        `[session-store] Get session for ${maskedKey}: ${safe_stringify_redacted(value)}`
      )
      return value
    } catch (_) {
      this.logger.silly(`[session-store] No session for ${maskedKey}`)
      return undefined
    }
  }

  // biome-ignore lint/correctness/noUnusedFunctionParameters: keep definition for koa-session store
  async set(key, sess, maxAge, { rolling, changed, ctx }) {
    this.logger.silly(`[session-store] Set session for ${mask_secret_id(key)}`)
    const cache = await this.initCache()
    let svalue
    try {
      svalue = JSON.stringify(sess)
    } catch (err) {
      this.logger.error(`[session-store] Failed to serialize session: ${err?.message || err}`)
      return
    }
    if (svalue === undefined) {
      return
    }

    // Rely on miolo settings for ttl / maxAge
    await cache.setItem(key, svalue)
  }

  // biome-ignore lint/correctness/noUnusedFunctionParameters: keep definition for koa-session store
  async destroy(key, { ctx }) {
    this.logger.silly(`[session-store] Destroy session for ${mask_secret_id(key)}`)
    const cache = await this.initCache()
    await cache.unsetItem(key)
  }

  getInnerKey(key) {
    if (this._cache === undefined) {
      this.logger.error("[session-store] Calling getInnerKey() before cache is inited")
      return key
    }
    return this._cache.getInnerKey(key)
  }
}

export function init_session_cache_store(cacheConfig, logger) {
  const options = miolo_cacher_options_for_session({ cache: cacheConfig }, logger)
  // Never serve sessions from stale per-process RAM when Redis is available;
  // in multi-instance deployments "combined" keeps revoked/logged-out sessions alive in other nodes.
  if (options?.type === "combined") {
    options.type = "redis"
  }
  const store = new SessionStore(options, logger)
  return store
}
