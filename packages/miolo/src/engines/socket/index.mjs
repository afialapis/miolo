import { Server } from "socket.io"

function init_socket(app, config) {
  if (config?.enabled !== true) {
    return
  }

  const logger = app.context.miolo.logger

  logger.info("[socket] Attaching Socket server")

  const io = new Server(app.http.server)

  if (config?.userRooms === true) {
    io.use(async (socket, next) => {
      try {
        const { store, options } = app.context.miolo.session || {}
        if (store && options) {
          // Create a fake Koa context to easily parse the signed cookies
          const ctx = app.createContext(
            socket.request,
            socket.request.res || { headersSent: false }
          )

          // Read the session cookie (Koa handles signature validation if options.signed is true)
          const sessionCookieValue = ctx.cookies.get(options.key, options)

          if (sessionCookieValue) {
            // If the cookie is present, koa-session stores the external key directly
            // or sometimes it's base64 encoded. koa-session's decode function:
            const sessionId = sessionCookieValue

            const session = await store.get(sessionId, undefined, {})

            if (session?.user) {
              const userId = session.user?.id
              socket.join(`user_${userId}`)
              socket.mioloUser = userId // Attach for convenience
              logger.verbose(`[socket] Socket ${socket.id} joined room user_${userId}`)
            }
          }
        }
      } catch (err) {
        logger.error(`[socket] Error parsing session: ${err.message}`)
      }
      next()
    })
  }

  io.on("connection", (socket) => {
    logger.verbose(`[socket] Connection from ${socket?.id || "?"} `)

    if (config?.ssr?.enabled === true) {
      socket.on("ssr-subscribe", (name) => {
        logger.verbose(`[socket] Socket ${socket.id} joined ssr room ${name}`)
        socket.join(`ssr:${name}`)
      })

      socket.on("ssr-unsubscribe", (name) => {
        logger.verbose(`[socket] Socket ${socket.id} left ssr room ${name}`)
        socket.leave(`ssr:${name}`)
      })

      socket.on("ssr-versions", async (keys) => {
        logger.verbose(`[socket] ssr-versions requested for ${socket.id}`)
        try {
          const ssrNamespace = config?.ssr?.namespace || "ssr"
          const ssr_versions = Array.isArray(keys)
            ? await app.context.miolo.cache.get_cache_versions(ssrNamespace, keys)
            : await app.context.miolo.cache.get_cache_versions(ssrNamespace)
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
        try {
          logger.verbose(`[socket] Call namespace ${ns.name}`)
          await ns.listener(app.context, ...args)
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
