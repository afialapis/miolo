const BASIC_AUTH_RE = /^Basic\s+([A-Za-z0-9+/=]+)$/i

const _normalize_prefix = (raw) => {
  if (typeof raw !== "string") {
    return ""
  }
  const trimmed = raw.trim().replace(/\/+$/, "").toLowerCase()
  return trimmed
}

const _matches_any_prefix = (rawPath, normalizedPrefixes) => {
  const pathNorm = (typeof rawPath === "string" ? rawPath : "/").replace(/\/+$/, "").toLowerCase()
  for (const prefix of normalizedPrefixes) {
    if (prefix === "" || pathNorm === prefix || pathNorm.startsWith(`${prefix}/`)) {
      return true
    }
  }
  return false
}

const _get_basic_credentials = (req) => {
  const sauth = req?.headers?.authorization

  if (typeof sauth !== "string") {
    return undefined
  }

  const match = BASIC_AUTH_RE.exec(sauth.trim())
  if (!match) {
    return undefined
  }

  try {
    const decoded = Buffer.from(match[1], "base64").toString("utf8")
    const colonIdx = decoded.indexOf(":")
    if (colonIdx < 0) {
      return undefined
    }
    const username = decoded.slice(0, colonIdx)
    const password = decoded.slice(colonIdx + 1)
    return { username, password }
  } catch (_) {
    return undefined
  }
}

const init_basic_auth_middleware = (app, options) => {
  let { auth_user, realm, paths } = options || {}
  if (typeof auth_user !== "function") {
    throw new Error("[auth][basic] auth_user must be a function")
  }
  if (!realm) {
    realm = "Secure Area"
  }
  const safeRealm = String(realm)
    .replace(/[\r\n]/g, "")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')

  async function basic_auth_middleware(ctx, next) {
    let aaccount
    try {
      aaccount = _get_basic_credentials(ctx.request)
    } catch (_) {}

    const unauth_err = () => {
      ctx.session = {
        user: undefined,
        authenticated: false,
        auth_method: undefined
      }

      ctx.status = 401
      ctx.set("WWW-Authenticate", `Basic realm="${safeRealm}", charset="UTF-8"`)
      ctx.body = {
        ok: false,
        data: {
          user: undefined,
          authenticated: false
        }
      }
    }

    if (!aaccount) {
      return unauth_err()
    }

    const authResult = await auth_user(aaccount.username, aaccount.password, ctx)
    const user = Array.isArray(authResult) ? authResult[0] : authResult

    if (!user) {
      return unauth_err()
    }

    ctx.session = {
      user,
      authenticated: true,
      auth_method: "basic"
    }

    await next()
  }

  if (!Array.isArray(paths) || paths.length === 0) {
    app.use(basic_auth_middleware)
  } else {
    const normalizedPrefixes = paths.map(_normalize_prefix)
    app.use(async (ctx, next) => {
      if (_matches_any_prefix(ctx.path, normalizedPrefixes)) {
        return await basic_auth_middleware(ctx, next)
      }
      return await next()
    })
  }
}

export { init_basic_auth_middleware }
