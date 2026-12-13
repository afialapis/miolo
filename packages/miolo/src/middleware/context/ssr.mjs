export function init_context_ssr(config, cache, logger) {
  const _invalidateOne = async (ctx, name, options = {}) => {
    if (!name) {
      return
    }

    const {
      namespace = config?.socket?.ssr?.namespace || "ssr",
      version = true,
      lazy = false,
      excludeCurrent = false,
      onlyCurrent = false,
      userIds = undefined,
      rooms = undefined
    } = options || {}

    if (version !== false) {
      await cache.set_cache_version(namespace, name)
    }

    const io = ctx?.miolo?.io
    if (io?.emitSsrRefresh) {
      await io.emitSsrRefresh(ctx, name, {
        lazy,
        excludeCurrent,
        onlyCurrent,
        userIds,
        rooms
      })
    } else {
      logger.verbose(`[ssr] Skipping socket ssr-refresh for ${name} (io not available)`)
    }
  }

  const invalidate = async (ctx, name, options = {}) => {
    if (Array.isArray(name)) {
      if (name.length === 0) {
        return
      }
      await Promise.all(name.map((n) => _invalidateOne(ctx, n, options)))
      return
    }

    await _invalidateOne(ctx, name, options)
  }

  return {
    invalidate
  }
}
