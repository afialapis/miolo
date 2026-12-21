import { Server } from "socket.io"

const SSR_KEY_RE = /^[a-zA-Z0-9_.:-]{1,128}$/
const DEFAULT_MAX_SSR_ROOMS = 100
const DEFAULT_MAX_VERSION_KEYS = 100
const DEFAULT_SOCKET_EVENT_MAX = 60
const DEFAULT_SOCKET_EVENT_WINDOW_MS = 10 * 1000

const _is_valid_ssr_key = (key) => typeof key === "string" && SSR_KEY_RE.test(key)

const _get_expected_protocol = (req, app) => {
  if (app?.proxy === true) {
    const forwardedProto = (req?.headers?.["x-forwarded-proto"] || "")
      .split(",")[0]
      .trim()
      .toLowerCase()
    if (forwardedProto === "https" || forwardedProto === "http") {
      return `${forwardedProto}:`
    }
  }
  return req?.socket?.encrypted ? "https:" : "http:"
}

const _is_origin_allowed = (req, app, allowedOrigins) => {
  const origin = req?.headers?.origin
  if (!origin) {
    return true
  }

  let parsedOrigin
  try {
    parsedOrigin = new URL(origin)
  } catch (_) {
    return false
  }

  if (Array.isArray(allowedOrigins) && allowedOrigins.length > 0) {
    return allowedOrigins.some((entry) => {
      if (entry instanceof RegExp) {
        return entry.test(origin)
      }
      return entry === origin
    })
  }

  if (typeof allowedOrigins === "function") {
    return Boolean(allowedOrigins(origin, req))
  }

  const forwardedHost = app?.proxy === true ? req.headers["x-forwarded-host"] : undefined
  const rawHost = (forwardedHost || req.headers.host || "").split(",")[0].trim()
  if (!rawHost) {
    return false
  }

  const expectedProto = _get_expected_protocol(req, app)
  return (
    parsedOrigin.host.toLowerCase() === rawHost.toLowerCase() &&
    parsedOrigin.protocol.toLowerCase() === expectedProto
  )
}

const _create_socket_rate_limiter = (maxEvents, windowMs) => {
  let count = 0
  let resetAt = Date.now() + windowMs
  return () => {
    const now = Date.now()
    if (now >= resetAt) {
      count = 1
      resetAt = now + windowMs
      return true
    }
    if (count >= maxEvents) {
      return false
    }
    count += 1
    return true
  }
}

function init_socket(app, config) {
  if (config?.enabled !== true) {
    return
  }

  const logger = app.context.miolo.logger

  logger.info("[socket] Attaching Socket server")

  const serverOptions = {
    ...(config?.cors ? { cors: config.cors } : {}),
    allowRequest: (req, callback) => {
      if (!_is_origin_allowed(req, app, config?.allowedOrigins)) {
        logger.warn(
          `[socket] Rejecting connection with disallowed Origin: ${req?.headers?.origin || "?"}`
        )
        return callback("Origin not allowed", false)
      }
      return callback(null, true)
    }
  }

  const io = new Server(app.http.server, serverOptions)

  io.disconnectSession = (sessionKey) => {
    if (!sessionKey) return
    try {
      io.in(`sess:${sessionKey}`).disconnectSockets(true)
    } catch (err) {
      logger.warn(`[socket] Error disconnecting session sockets: ${err?.message || err}`)
    }
  }

  io.use(async (socket, next) => {
    const { store, options } = app.context.miolo.session || {}
    const hasSessionStore = Boolean(store && options)
    const requireAuth = config?.requireAuth ?? hasSessionStore

    if (
      !hasSessionStore &&
      config?.requireAuth === undefined &&
      process.env.NODE_ENV === "production"
    ) {
      logger.warn(
        "[socket] Socket.IO is enabled without a passport session store; connections are unauthenticated unless requireAuth / custom auth is configured."
      )
    }

    if (hasSessionStore) {
      try {
        // Provide no-op header methods so cookies.get({ signed: true }) never throws on WebSocket upgrades
        // when trying to expire an invalid/rotated .sig cookie.
        const stubRes = socket.request.res || {
          headersSent: false,
          getHeader: () => undefined,
          setHeader: () => {}
        }
        const ctx = app.createContext(socket.request, stubRes)

        const cookieOpts = {
          ...options,
          signed: options.signed !== false
        }
        const sessionCookieValue = ctx.cookies.get(options.key, cookieOpts)

        if (sessionCookieValue) {
          const session = await store.get(sessionCookieValue, undefined, {})
          const isExpired = typeof session?._expire === "number" && session._expire < Date.now()

          if (session && !isExpired && session.authenticated === true && session.user) {
            const userId = session.user?.id
            socket.mioloAuthenticated = true
            socket.mioloSession = session
            socket.mioloSessionKey = sessionCookieValue
            socket.mioloSessionExpire = session._expire
            socket.mioloUser = userId

            socket.join(`sess:${sessionCookieValue}`)

            if (config?.userRooms === true && userId !== undefined && userId !== null) {
              socket.join(`user_${userId}`)
              logger.verbose(`[socket] Socket ${socket.id} joined room user_${userId}`)
            }
          }
        }
      } catch (err) {
        logger.error(`[socket] Error parsing session: ${err.message}`)
      }
    }

    if (requireAuth && socket.mioloAuthenticated !== true) {
      logger.warn(`[socket] Rejecting unauthenticated connection ${socket.id}`)
      return next(new Error("Unauthorized"))
    }

    next()
  })

  const maxSsrRooms = config?.ssr?.maxRoomsPerSocket || DEFAULT_MAX_SSR_ROOMS
  const maxVersionKeys = config?.ssr?.maxVersionKeys || DEFAULT_MAX_VERSION_KEYS
  const maxEvents = config?.ssr?.maxEventsPerWindow || DEFAULT_SOCKET_EVENT_MAX
  const eventWindowMs = config?.ssr?.eventWindowMs || DEFAULT_SOCKET_EVENT_WINDOW_MS
  const canSubscribe =
    typeof config?.ssr?.canSubscribe === "function" ? config.ssr.canSubscribe : undefined

  const _checkSocketSession = (socket) => {
    if (typeof socket.mioloSessionExpire === "number" && socket.mioloSessionExpire < Date.now()) {
      logger.warn(`[socket] Disconnecting socket ${socket.id} due to expired session`)
      socket.disconnect?.(true)
      return false
    }
    return true
  }

  io.on("connection", (socket) => {
    logger.verbose(`[socket] Connection from ${socket?.id || "?"} `)
    const allowEvent = _create_socket_rate_limiter(maxEvents, eventWindowMs)

    if (config?.ssr?.enabled === true) {
      const subscribedSsrRooms = new Set()

      socket.on("ssr-subscribe", async (name) => {
        if (!_checkSocketSession(socket) || !allowEvent()) {
          return
        }
        if (!_is_valid_ssr_key(name)) {
          logger.warn(`[socket] Invalid ssr-subscribe room name from ${socket.id}`)
          return
        }
        if (canSubscribe && !(await canSubscribe(socket, name))) {
          logger.warn(`[socket] Unauthorized ssr-subscribe to ${name} from ${socket.id}`)
          return
        }
        if (!subscribedSsrRooms.has(name) && subscribedSsrRooms.size >= maxSsrRooms) {
          logger.warn(`[socket] Socket ${socket.id} exceeded max SSR room limit (${maxSsrRooms})`)
          return
        }
        subscribedSsrRooms.add(name)
        logger.verbose(`[socket] Socket ${socket.id} joined ssr room ${name}`)
        socket.join(`ssr:${name}`)
      })

      socket.on("ssr-unsubscribe", (name) => {
        if (!_checkSocketSession(socket) || !allowEvent()) {
          return
        }
        if (!_is_valid_ssr_key(name)) {
          return
        }
        subscribedSsrRooms.delete(name)
        logger.verbose(`[socket] Socket ${socket.id} left ssr room ${name}`)
        socket.leave(`ssr:${name}`)
      })

      socket.on("ssr-versions", async (keys) => {
        if (!_checkSocketSession(socket) || !allowEvent()) {
          return
        }
        logger.verbose(`[socket] ssr-versions requested for ${socket.id}`)
        try {
          if (keys !== undefined && !Array.isArray(keys)) {
            logger.warn(`[socket] Invalid ssr-versions keys payload from ${socket.id}`)
            return
          }
          let validKeys
          if (Array.isArray(keys)) {
            if (keys.length > maxVersionKeys) {
              logger.warn(
                `[socket] Socket ${socket.id} exceeded max ssr-versions keys (${maxVersionKeys})`
              )
              return
            }
            validKeys = keys.filter(_is_valid_ssr_key)
            if (canSubscribe) {
              const allowed = []
              for (const k of validKeys) {
                if (await canSubscribe(socket, k)) {
                  allowed.push(k)
                }
              }
              validKeys = allowed
            }
          } else if (config?.ssr?.allowUnfilteredVersions === false) {
            logger.warn(`[socket] Rejected unfiltered ssr-versions request from ${socket.id}`)
            return
          }

          const ssrNamespace = config?.ssr?.namespace || "ssr"
          let ssr_versions = Array.isArray(validKeys)
            ? await app.context.miolo.cache.get_cache_versions(ssrNamespace, validKeys)
            : await app.context.miolo.cache.get_cache_versions(ssrNamespace)

          if (!Array.isArray(validKeys) && canSubscribe && ssr_versions) {
            const filtered = {}
            for (const [k, v] of Object.entries(ssr_versions)) {
              if (await canSubscribe(socket, k)) {
                filtered[k] = v
              }
            }
            ssr_versions = filtered
          }

          socket.emit("ssr-versions", ssr_versions)
          logger.verbose(
            `[socket] ssr-versions sent for ${socket.id}: ${JSON.stringify(ssr_versions)}`
          )
        } catch (err) {
          logger.error(`[socket] Error getting cache versions: ${err.message}`)
        }
      })
    }

    if (config?.connection) {
      config.connection(socket)
    }

    for (const ns of config?.namespaces || []) {
      socket.on(ns.name, async (...args) => {
        if (!_checkSocketSession(socket) || !allowEvent()) {
          return
        }
        try {
          logger.verbose(`[socket] Call namespace ${ns.name}`)
          // Pass an isolated per-socket context using descriptors so Koa's delegated
          // context.socket setter (which expects this.request) is never invoked.
          const socketCtx = Object.create(app.context, {
            socket: { value: socket, enumerable: true, writable: true, configurable: true },
            mioloUser: {
              value: socket.mioloUser,
              enumerable: true,
              writable: true,
              configurable: true
            },
            mioloSession: {
              value: socket.mioloSession,
              enumerable: true,
              writable: true,
              configurable: true
            }
          })
          await ns.listener(socketCtx, ...args)
        } catch (error) {
          logger.error(`[socket] Error calling namespace ${ns.name}: ${error.message}`)
        }
      })
    }
  })

  if (config?.ssr?.enabled === true) {
    io.emitSsrVersions = async (ctx, keys = undefined) => {
      logger.verbose(`[socket] Emitting ssr-versions`)
      try {
        const ssrNamespace = config?.ssr?.namespace || "ssr"
        const ssr_versions = Array.isArray(keys)
          ? await ctx.miolo.cache.get_cache_versions(ssrNamespace, keys)
          : await ctx.miolo.cache.get_cache_versions(ssrNamespace)
        io.emit("ssr-versions", ssr_versions)
        logger.verbose(`[socket] ssr-versions sent: ${JSON.stringify(ssr_versions)}`)
      } catch (err) {
        logger.error(`[socket] Error emitting cache versions: ${err.message}`)
      }
    }

    io.emitSsrRefresh = async (ctx, name, options = {}) => {
      const {
        lazy = false,
        excludeCurrent = false,
        onlyCurrent = false,
        userIds = undefined,
        rooms = undefined
      } = options || {}
      logger.verbose(`[socket] Emitting ssr-refresh for ${name} ${lazy ? "(lazy)" : ""}`)
      try {
        const opts = { name, lazy }
        if (excludeCurrent || onlyCurrent) {
          const socketId = ctx?.request?.headers?.["x-socket-id"]
          if (socketId) {
            if (excludeCurrent) {
              opts.exclude_socket_id = socketId
            } else {
              opts.only_socket_id = socketId
            }
          }
        }

        const hasExplicitTarget = userIds !== undefined || rooms !== undefined
        const targetRoomsSet = new Set()

        if (userIds !== undefined) {
          if (config?.userRooms !== true) {
            logger.warn(
              "[socket] emitSsrRefresh called with userIds but socket.userRooms is not enabled"
            )
          }
          const normalizedUserIds = Array.isArray(userIds) ? userIds : [userIds]
          for (const id of normalizedUserIds) {
            if (id !== undefined && id !== null && id !== "") {
              targetRoomsSet.add(`user_${id}`)
            }
          }
        }

        if (rooms !== undefined) {
          const normalizedRooms = Array.isArray(rooms) ? rooms : [rooms]
          for (const room of normalizedRooms) {
            if (room !== undefined && room !== null && room !== "") {
              targetRoomsSet.add(room)
            }
          }
        }

        if (hasExplicitTarget) {
          const targetRooms = Array.from(targetRoomsSet)
          if (targetRooms.length === 0) {
            logger.verbose(
              `[socket] ssr-refresh skipped for ${name} (explicit target resolved to 0 rooms)`
            )
            return
          }
          io.to(targetRooms).emit("ssr-refresh", opts)
          logger.verbose(
            `[socket] ssr-refresh sent for ${name} to rooms ${JSON.stringify(targetRooms)}`
          )
        } else {
          io.to(`ssr:${name}`).emit("ssr-refresh", opts)
          logger.verbose(`[socket] ssr-refresh sent for ${name}`)
        }
      } catch (err) {
        logger.error(`[socket] Error emitting ssr-refresh: ${err.message}`)
      }
    }
  }

  app.context.miolo.io = io
}

export { init_socket }
