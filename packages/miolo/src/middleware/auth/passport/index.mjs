import crypto from "node:crypto"
import Router from "@koa/router"
import passport from "koa-passport"
import { Strategy as GoogleStrategy } from "passport-google-oauth20"
import LocalStrategy from "passport-local"
import { init_session_middleware } from "./session/index.mjs"

// local: {
//   get_user_id:     (user, done) => done(null, user.id), // default
//   find_user_by_id: (id, done) => done(null, {id: 1}),  // ok=> done(null, user)  err=> done(error, null)
//   local_auth_user: (username, password, done) => done(null, {id: 1})
//                    // auth=> done(null, user) noauth=> done(null, false, {message: ''}) err=> done(error, null)
//   local_url_login : '/login',
//   local_url_logout: '/logout',
//   local_url_login_redirect: undefined
//   local_url_logout_redirect: '/'
//   google_auth_user: (accessToken, refreshToken, profile, done, ctx) => done(null, {id: 1})
//                    // auth=> done(null, user) noauth=> done(null, false, {message: ''}) err=> done(error, null)
//   google_client_id: 'your-google-client-id',
//   google_client_secret: 'your-google-client-secret',
//   google_url_login : '/auth/google',
//   google_url_callback : '/auth/google/callback',
//   google_url_logout: '/logout',
//   google_url_login_redirect: undefined
//   google_url_logout_redirect: '/'
// }

const def_get_user_id = async (user, _ctx) => user?.id

const def_find_user_by_id = async (_id, _ctx) => {
  throw new Error("You need to define auth.passport.find_user_by_id")
}

const def_local_auth_user = async (_username, _password, _ctx) => {
  throw new Error("You need to define auth.passport.local_auth_user")
}

const def_google_auth_user = async (_accessToken, _refreshToken, _profile, _ctx) => {
  throw new Error("You need to define auth.passport.google_auth_user")
}

const _has_control_or_backslash = (str) => {
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f || code === 0x5c) {
      return true
    }
  }
  return false
}

const _sanitize_redirect_url = (rawUrl, fallback = "/") => {
  if (typeof rawUrl !== "string" || _has_control_or_backslash(rawUrl)) {
    return fallback
  }
  if (!rawUrl.startsWith("/") || rawUrl.startsWith("//")) {
    return fallback
  }
  try {
    const parsed = new URL(rawUrl, "http://miolo.local")
    if (parsed.origin !== "http://miolo.local") {
      return fallback
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`
  } catch (_) {
    return fallback
  }
}

const _timing_safe_equal_str = (a, b) => {
  if (typeof a !== "string" || typeof b !== "string" || a.length === 0) {
    return false
  }
  const bufA = Buffer.from(a, "utf8")
  const bufB = Buffer.from(b, "utf8")
  if (bufA.length !== bufB.length) {
    return false
  }
  return crypto.timingSafeEqual(bufA, bufB)
}

const init_passport_auth_middleware = (app, options, sessionConfig, cacheConfig) => {
  const {
    get_user_id,
    find_user_by_id,
    local_auth_user,
    local_url_login,
    local_url_logout,
    local_url_login_redirect,
    local_url_logout_redirect,
    google_auth_user,
    google_client_id,
    google_client_secret,
    google_url_login,
    google_url_callback,
    google_url_logout,
    google_url_login_redirect,
    google_url_logout_redirect,
    after_login_callback,
    after_session_cookie_callback,
    before_logout_callback
  } = options

  const browser_session_cookie_key = `${sessionConfig?.options?.key || "koa.sess"}.bsess`
  const browser_session_cookie_options = {
    httpOnly: true,
    secure: sessionConfig?.options?.secure === true,
    sameSite: sessionConfig?.options?.sameSite || "lax"
  }

  //const local_options = {}

  // fallback funcs
  const get_user_id_f = get_user_id || def_get_user_id
  const find_user_by_id_f = find_user_by_id || def_find_user_by_id
  const local_auth_user_f = local_auth_user || def_local_auth_user
  const local_url_login_f = local_url_login || "/login"
  const local_url_logout_f = local_url_logout || "/logout"
  const google_auth_user_f = google_auth_user || def_google_auth_user

  const google_url_login_f = google_url_login || "/auth/google"
  const google_url_callback_f = google_url_callback || "/auth/google/callback"
  const google_url_logout_f = google_url_logout || "/logout"

  const koaPassport = new passport.KoaPassport()

  // init passport
  const serialize_user = (req, user, done) => {
    const ctx = req?.ctx
    process.nextTick(() => {
      try {
        ctx?.miolo?.logger?.debug(`[auth][passport] serializing user...`)
        if (ctx) {
          ctx.sessionId = ctx.session?.externalKey
            ? ctx.getSessionStoreKey(ctx.session?.externalKey)
            : undefined
        }
        Promise.resolve(get_user_id_f(user, ctx))
          .then((uid) => {
            return done(null, uid || false)
          })
          .catch((error) => {
            const msg = `Error serializing user: ${error}`
            ctx?.miolo?.logger?.error(`[auth][passport] ${msg}`)
            return done(null, false, { message: msg })
          })
      } catch (error) {
        const msg = `Error serializing user: ${error}`
        ctx?.miolo?.logger?.error(`[auth][passport] ${msg}`)
        return done(null, false, { message: msg })
      }
    })
  }

  const deserialize_user = (req, id, done) => {
    const ctx = req?.ctx
    process.nextTick(() => {
      try {
        ctx?.miolo?.logger?.debug(`[auth][passport] deserializing user...`)
        if (ctx) {
          ctx.sessionId = ctx.session?.externalKey
            ? ctx.getSessionStoreKey(ctx.session?.externalKey)
            : undefined
        }
        Promise.resolve(find_user_by_id_f(id, ctx))
          .then((user) => {
            return done(null, user || false)
          })
          .catch((error) => {
            const msg = `Error deserializing user: ${error}`
            ctx?.miolo?.logger?.error(`[auth][passport] ${msg}`)
            return done(null, false, { message: msg })
          })
      } catch (error) {
        const msg = `Error deserializing user: ${error}`
        ctx?.miolo?.logger?.error(`[auth][passport] ${msg}`)
        return done(null, false, { message: msg })
      }
    })
  }

  const local_strategy = new LocalStrategy.Strategy(
    { passReqToCallback: true },
    (req, username, password, done) => {
      const ctx = req?.ctx
      if (ctx) {
        ctx.sessionId = ctx.session?.externalKey
          ? ctx.getSessionStoreKey(ctx.session?.externalKey)
          : undefined
      }
      try {
        Promise.resolve(local_auth_user_f(username, password, ctx))
          .then(([user, msg]) => {
            if (ctx) {
              ctx.body = {
                authenticated: user || false,
                message: msg,
                user: user,
                config: {
                  auth_method: "local"
                }
              }
            }
            return done(null, user || false, { message: msg || "" })
          })
          .catch((error) => {
            const msg = `Error local auth user: ${error}`
            ctx?.miolo?.logger?.error(`[auth][passport] ${msg}`)
            return done(null, false, { message: msg })
          })
      } catch (error) {
        const msg = `Error local auth user: ${error}`
        ctx?.miolo?.logger?.error(`[auth][passport] ${msg}`)
        return done(null, false, { message: msg })
      }
    }
  )

  koaPassport.serializeUser(serialize_user)
  koaPassport.deserializeUser(deserialize_user)
  koaPassport.use(local_strategy)

  if (google_client_id) {
    const google_strategy = new GoogleStrategy(
      {
        clientID: google_client_id,
        clientSecret: google_client_secret,
        callbackURL: google_url_callback_f,
        passReqToCallback: true,
        proxy: process.env.NODE_ENV === "production"
      },
      (req, accessToken, refreshToken, profile, done) => {
        const ctx = req?.ctx
        if (ctx) {
          ctx.sessionId = ctx.session?.externalKey
            ? ctx.getSessionStoreKey(ctx.session?.externalKey)
            : undefined
        }
        try {
          Promise.resolve(google_auth_user_f(accessToken, refreshToken, profile, ctx))
            .then(([user, msg]) => {
              if (ctx) {
                ctx.body = {
                  authenticated: user || false,
                  message: msg,
                  user: user,
                  config: {
                    auth_method: "google"
                  }
                }
              }
              return done(null, user || false, { message: msg || "" })
            })
            .catch((error) => {
              const msg = `Error google auth user: ${error}`
              ctx?.miolo?.logger?.error(`[auth][passport] ${msg}`)
              return done(null, false, { message: msg })
            })
        } catch (error) {
          const msg = `Error google auth user: ${error}`
          ctx?.miolo?.logger?.error(`[auth][passport] ${msg}`)
          return done(null, false, { message: msg })
        }
      }
    )
    koaPassport.use("google", google_strategy)
  }

  init_session_middleware(app, sessionConfig, cacheConfig)

  app.use(koaPassport.initialize())
  app.use(koaPassport.session())

  async function _ensure_ctx_user(ctx, next) {
    try {
      if (ctx.session.authenticated) {
        if (!ctx.state.user) {
          ctx.miolo.logger.debug(
            `[auth][passport] _ensure_ctx_user() - stale session detected (sessionId ${ctx.sessionId}), clearing`
          )
          ctx.session.user = undefined
          ctx.session.authenticated = false
          ctx.session.auth_method = undefined
          ctx.sessionId = undefined
          ctx.cookies.set(browser_session_cookie_key, null, browser_session_cookie_options)
          if (typeof ctx.logout === "function") {
            await ctx.logout()
          }
          ctx.session = null
        } else {
          ctx.session.user = ctx.state.user

          if (!ctx.cookies.get(browser_session_cookie_key)) {
            ctx.cookies.set(browser_session_cookie_key, "1", browser_session_cookie_options)

            if (after_session_cookie_callback) {
              try {
                await after_session_cookie_callback(ctx)
              } catch (error) {
                ctx.miolo.logger.error(
                  `[auth][passport] Error after_session_cookie_callback: ${error}`
                )
              }
            }
          }
        }
      }
    } catch (_) {}
    await next()
  }
  app.use(_ensure_ctx_user)

  // handle auth routes
  const handleLocalLogIn = (ctx, _next) => {
    ctx.miolo.logger.debug(`[auth][local] handleLocalLogIn() - authenticating...`)
    return koaPassport.authenticate("local", async (err, user, info, _status) => {
      const noUser = user === false || user === undefined || user === null
      const hasErr = err !== undefined && err !== null
      if (noUser || hasErr) {
        ctx.miolo.logger.debug(`[auth][local] handleLocalLogIn() - user not authenticated`)
        ctx.session.user = undefined
        ctx.session.authenticated = false
        ctx.session.auth_method = undefined
        ctx.sessionId = undefined

        // This will show error logs on the catcher middleware
        // ctx.throw(401)

        ctx.status = 401

        ctx.body = {
          ok: false,
          data: {
            user: undefined,
            authenticated: false,
            info: info
          },
          error: err?.message || err?.stack || err
        }
      } else {
        ctx.miolo.logger.debug(`[auth][local] handleLocalLogIn() - user authenticated`)
        // Wipe pre-auth session state; ctx.login() regenerates externalKey via SessionManager
        ctx.session = {}
        await ctx.login(user)
        ctx.session.user = user // ctx.state.user
        ctx.session.authenticated = true
        ctx.session.auth_method = "local"
        ctx.cookies.set(browser_session_cookie_key, "1", browser_session_cookie_options)

        ctx.body = {
          ok: true,
          data: {
            user: user,
            authenticated: true,
            config: {
              auth_method: "local"
            }
          }
        }

        if (after_login_callback) {
          try {
            await after_login_callback(ctx)
          } catch (error) {
            ctx.miolo.logger.error(`[auth][passport] Error after_login_callback: ${error}`)
          }
        }

        if (local_url_login_redirect !== undefined) {
          ctx.redirect(_sanitize_redirect_url(local_url_login_redirect, "/"))
        }
      }
    })(ctx)
  }

  // handle auth routes
  const handleGoogleLogin = (ctx, next) => {
    ctx.miolo.logger.debug(`[auth][google] handleGoogleLogin() - authenticating...`)

    const fallbackRedirect = _sanitize_redirect_url(google_url_login_redirect, "/")
    const redirectUrl = _sanitize_redirect_url(ctx.query.redirect, fallbackRedirect)
    const state = crypto.randomBytes(32).toString("hex")

    ctx.session.oauth_google_state = state
    ctx.session.oauth_google_redirect = redirectUrl

    ctx.miolo.logger.info(
      `[auth][google] handleGoogleLogin() - authenticating with redirectUrl: ${redirectUrl}`
    )

    const strategy = koaPassport.authenticate("google", {
      scope: ["profile", "email"],
      state
    })

    return strategy(ctx, next)
  }

  const handleGoogleCallback = (ctx, next) => {
    ctx.miolo.logger.debug(`[auth][google] handleGoogleCallback() - authenticating...`)

    const expectedState = ctx.session?.oauth_google_state
    const receivedState = ctx.query?.state
    const savedRedirect = ctx.session?.oauth_google_redirect

    // Single-use state: consume immediately to prevent replay
    if (ctx.session) {
      delete ctx.session.oauth_google_state
      delete ctx.session.oauth_google_redirect
    }

    if (!_timing_safe_equal_str(expectedState, receivedState)) {
      ctx.miolo.logger.warn(
        `[auth][google] handleGoogleCallback() - invalid or missing OAuth state parameter`
      )
      ctx.status = 403
      ctx.body = {
        ok: false,
        error: "Invalid OAuth state"
      }
      return
    }

    return koaPassport.authenticate("google", async (err, user, info, _status) => {
      if (err || !user) {
        ctx.miolo.logger.debug(`[auth][google] handleGoogleCallback() - user not authenticated`)
        ctx.session.user = undefined
        ctx.session.authenticated = false
        ctx.session.auth_method = undefined
        ctx.sessionId = undefined

        // This will show error logs on the catcher middleware
        // ctx.throw(401)

        ctx.status = 401

        ctx.body = {
          ok: err === undefined,
          data: {
            user: undefined,
            authenticated: false,
            info: info
          },
          error: err
        }

        ctx.redirect(_sanitize_redirect_url(google_url_logout_redirect, "/"))
      } else {
        ctx.miolo.logger.debug(`[auth][google] handleGoogleCallback() - user authenticated`)
        // Wipe pre-auth session state; ctx.login() regenerates externalKey via SessionManager
        ctx.session = {}
        await ctx.login(user)
        ctx.session.user = user // ctx.state.user
        ctx.session.authenticated = true
        ctx.session.auth_method = "google"
        ctx.cookies.set(browser_session_cookie_key, "1", browser_session_cookie_options)

        if (after_login_callback) {
          try {
            await after_login_callback(ctx)
          } catch (error) {
            ctx.miolo.logger.error(`[auth][passport] Error after_login_callback: ${error}`)
          }
        }

        const fallbackRedirect = _sanitize_redirect_url(google_url_login_redirect, "/")
        const redirectUrl = _sanitize_redirect_url(savedRedirect, fallbackRedirect)

        ctx.miolo.logger.info(
          `[auth][google] handleGoogleCallback() - redirecting to: ${redirectUrl}`
        )

        ctx.redirect(redirectUrl)
      }
    })(ctx, next)
  }

  const handleLogOut = async (ctx, _next) => {
    if (ctx.session?.authenticated) {
      ctx.miolo.logger.debug(`[auth][passport] handleLogOut() - logging out...`)

      const authMethod = ctx.session.auth_method

      if (before_logout_callback) {
        try {
          await before_logout_callback(ctx)
        } catch (error) {
          ctx.miolo.logger.error(`[auth][passport] Error before_logout_callback: ${error}`)
        }
      }

      ctx.session.user = undefined
      ctx.session.authenticated = false
      ctx.session.auth_method = undefined
      ctx.sessionId = undefined

      if (typeof ctx.logout === "function") {
        await ctx.logout()
      }

      // Destroy session completely in store and expire session cookie
      ctx.session = null
      ctx.cookies.set(browser_session_cookie_key, null, browser_session_cookie_options)

      ctx.body = {
        ok: true,
        data: {
          user: undefined,
          authenticated: false
        }
      }

      const logoutRedirect =
        authMethod === "google" ? google_url_logout_redirect : local_url_logout_redirect
      if (logoutRedirect !== undefined) {
        ctx.redirect(_sanitize_redirect_url(logoutRedirect, "/"))
      }
    } else {
      ctx.miolo.logger.debug(`[auth][passport] handleLogOut() - logging out (unauthed)...`)

      // This will show error logs on the catcher middleware
      // ctx.throw(401)

      ctx.status = 401
      ctx.body = {
        ok: true,
        data: {
          user: undefined,
          authenticated: false
        }
      }
    }
  }

  // Init the router
  const login_router = new Router()
  login_router.post(local_url_login_f, handleLocalLogIn)
  login_router.post(local_url_logout_f, handleLogOut)
  login_router.get(google_url_login_f, handleGoogleLogin)
  login_router.get(google_url_callback_f, handleGoogleCallback)
  if (google_url_logout_f !== local_url_logout_f) {
    login_router.post(google_url_logout_f, handleLogOut)
  }

  app.use(login_router.routes())
}

export { init_passport_auth_middleware }
