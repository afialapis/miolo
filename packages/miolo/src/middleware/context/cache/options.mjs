function _miolo_cacher_options_merge(def, opt, logger) {
  const redis_host = opt?.redis?.host || def?.redis?.host || process.env?.REDIS_HOST || "127.0.0.1"
  const redis_port = opt?.redis?.port || def?.redis?.port || process.env?.REDIS_PORT || 6379

  const redis_username =
    opt?.redis?.username ||
    def?.redis?.username ||
    process.env?.MIOLO_REDIS_USERNAME ||
    process.env?.REDIS_USERNAME ||
    ""
  const redis_password =
    opt?.redis?.password ||
    def?.redis?.password ||
    process.env?.MIOLO_REDIS_PASSWORD ||
    process.env?.REDIS_PASSWORD ||
    ""

  let redis_credentials = ""
  if (redis_username || redis_password) {
    const encUser = redis_username ? encodeURIComponent(redis_username) : ""
    const encPass = redis_password ? encodeURIComponent(redis_password) : ""
    redis_credentials = encPass ? `${encUser}:${encPass}@` : `${encUser}@`
  }

  const useTls =
    opt?.redis?.tls === true || def?.redis?.tls === true || process.env?.MIOLO_REDIS_TLS === "true"
  const scheme = useTls ? "rediss" : "redis"

  const redis_url =
    opt?.redis?.url ||
    def?.redis?.url ||
    `${scheme}://${redis_credentials}${redis_host}:${redis_port}`

  const rawPingInterval =
    opt?.redis?.pingInterval ??
    def?.redis?.pingInterval ??
    (process.env?.MIOLO_REDIS_PING_INTERVAL !== undefined
      ? Number.parseInt(process.env.MIOLO_REDIS_PING_INTERVAL, 10)
      : 30000)
  const pingInterval =
    typeof rawPingInterval === "number" && Number.isFinite(rawPingInterval) && rawPingInterval > 0
      ? rawPingInterval
      : undefined

  const redis_socket = {
    keepAlive: true,
    keepAliveInitialDelay: 5000,
    ...(def?.redis?.socket || {}),
    ...(opt?.redis?.socket || {})
  }

  return {
    type: opt?.type || def?.type,
    redis: {
      url: redis_url,
      ...(pingInterval ? { pingInterval } : {}),
      socket: redis_socket
    },
    namespace: opt?.namespace || def?.namespace,
    version: opt?.version || def?.version,
    clean: opt?.clean === true || def?.clean === true,
    ttl: opt?.ttl || def?.ttl,
    log: logger
  }
}

export function miolo_cacher_options_for_fly(config, options, logger) {
  const d = config.cache.default

  return _miolo_cacher_options_merge(d, options, logger)
}

export function miolo_cacher_options_for_calustra(config, logger) {
  const d = config.cache.default
  const c = config.cache.calustra

  return _miolo_cacher_options_merge(d, c, logger)
}

export function miolo_cacher_options_for_session(config, logger) {
  const d = config.cache.default
  const s = config.cache.session

  return _miolo_cacher_options_merge(d, s, logger)
}

export function miolo_cacher_options_for_custom(config, logger) {
  const d = config.cache.default
  const cs = config.cache.custom || {}

  const custom = Object.create(null)

  for (const [name, c] of Object.entries(cs)) {
    if (name === "__proto__" || name === "constructor" || name === "prototype") {
      continue
    }
    const opt = _miolo_cacher_options_merge(d, c, logger)
    opt.namespace = opt.namespace || `miolo-${name}`

    custom[name] = opt
  }

  return custom
}
