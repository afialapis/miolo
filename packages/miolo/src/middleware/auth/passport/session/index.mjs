import { createSession } from "koa-session"
import { resolve_session_secret } from "../../../../config/secret.mjs"
import { init_session_cache_store } from "./store.mjs"

/**
 * Middleware for session
 * @param ctx
 * @param next
 */
function init_session_middleware(app, sessionConfig, cacheConfig) {
  const logger = app.context.miolo.logger
  const store = init_session_cache_store(cacheConfig, logger)

  const secret = resolve_session_secret(sessionConfig?.secret, logger, "auth][session")
  app.keys = [secret]

  const options = {
    store,
    ...(sessionConfig?.options || {})
  }

  app.context.miolo.session = {
    store,
    options,
    destroyByKey: async (externalKey) => {
      if (!externalKey) return
      await store.destroy(externalKey, {})
      app.context.miolo.io?.disconnectSession?.(externalKey)
    }
  }

  app.use(createSession(options, app))

  app.use(async (ctx, next) => {
    ctx.getSessionStoreKey = (externalKey) => {
      return store.getInnerKey(externalKey)
    }
    await next()
  })

  app.initSessionStore = async () => {
    await store.initCache()
  }
  app.closeSessionStore = async () => {
    await store.closeCache()
  }
}

export { init_session_middleware }
