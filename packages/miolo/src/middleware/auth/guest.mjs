import crypto from "node:crypto"
import { resolve_session_secret } from "../../config/secret.mjs"

const DEFAULT_GUEST_MAX_AGE_MS = 86400 * 1000 // 1 day in ms
const GUEST_JWT_PURPOSE = "miolo-guest"

function _get_max_age_ms(session) {
  const raw = Number(session?.options?.maxAge)
  if (Number.isFinite(raw) && raw > 0) {
    return raw
  }
  return DEFAULT_GUEST_MAX_AGE_MS
}

function _derive_guest_signing_key(secret) {
  return crypto.createHmac("sha256", secret).update("miolo:guest-jwt:v1").digest()
}

function _sign_hs256_jwt(payload, signingKey) {
  const headerB64 = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url")
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString("base64url")
  const signingInput = `${headerB64}.${payloadB64}`
  const sigB64 = crypto.createHmac("sha256", signingKey).update(signingInput).digest("base64url")
  return `${signingInput}.${sigB64}`
}

function _verify_hs256_jwt(token, signingKey) {
  if (typeof token !== "string" || token.length === 0 || token.length > 4096) {
    return null
  }
  const parts = token.split(".")
  if (parts.length !== 3) {
    return null
  }
  const [headerB64, payloadB64, sigB64] = parts

  let header
  try {
    header = JSON.parse(Buffer.from(headerB64, "base64url").toString("utf8"))
  } catch (_) {
    return null
  }
  if (header?.alg !== "HS256") {
    return null
  }

  const expectedSig = crypto
    .createHmac("sha256", signingKey)
    .update(`${headerB64}.${payloadB64}`)
    .digest("base64url")

  const sigBuf = Buffer.from(sigB64, "utf8")
  const expectedBuf = Buffer.from(expectedSig, "utf8")
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null
  }

  let payload
  try {
    payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"))
  } catch (_) {
    return null
  }
  if (
    !payload ||
    typeof payload.buid !== "string" ||
    typeof payload.exp !== "number" ||
    payload.admin !== false ||
    payload.purpose !== GUEST_JWT_PURPOSE
  ) {
    return null
  }
  if (payload.exp <= Math.floor(Date.now() / 1000)) {
    return null
  }

  return payload
}

function _get_cookie_properties(session) {
  const maxAge = _get_max_age_ms(session)
  const secure =
    session?.options?.secure !== undefined
      ? session.options.secure === true
      : process.env.NODE_ENV === "production"

  return {
    maxAge,
    httpOnly: session?.options?.httpOnly !== false,
    secure,
    sameSite: session?.options?.sameSite || "lax"
  }
}

const init_guest_auth_middleware = (app, options, session) => {
  const logger = app.context.miolo.logger

  const secret = resolve_session_secret(session?.secret, logger, "auth][guest")
  const guestSigningKey = _derive_guest_signing_key(secret)

  const maxAgeMs = _get_max_age_ms(session)
  const useCustomTokenMaker = typeof options?.make_guest_token === "function"
  const customTokenVerifier =
    typeof options?.verify_guest_token === "function" ? options.verify_guest_token : undefined

  if (useCustomTokenMaker && !customTokenVerifier) {
    const msg =
      "[auth][guest] make_guest_token is configured without verify_guest_token; refusing to accept unverified guest tokens."
    if (process.env.NODE_ENV === "production") {
      logger.error(msg)
      throw new Error(msg)
    }
    logger.warn(msg)
  }

  const _make_guest_token = async () => {
    if (useCustomTokenMaker) {
      return await options.make_guest_token(session || {})
    }
    const nowSec = Math.floor(Date.now() / 1000)
    const payload = {
      purpose: GUEST_JWT_PURPOSE,
      admin: false,
      buid: crypto.randomUUID(),
      iat: nowSec,
      exp: nowSec + Math.ceil(maxAgeMs / 1000)
    }
    return _sign_hs256_jwt(payload, guestSigningKey)
  }

  const _is_valid_token = async (token) => {
    if (typeof token !== "string" || token.length === 0) {
      return false
    }
    if (customTokenVerifier) {
      return Boolean(await customTokenVerifier(token, session || {}))
    }
    if (useCustomTokenMaker) {
      // Fail closed: never trust arbitrary client-supplied tokens without a verifier
      return false
    }
    return _verify_hs256_jwt(token, guestSigningKey) !== null
  }

  async function guest_auth_middleware(ctx, next) {
    // Try to get our token from cookie (client) or header (server)
    let token = ctx.cookies.get("token") || ctx.headers.token
    let issuedNew = false

    const valid = await _is_valid_token(token)
    if (!valid) {
      if (token) {
        logger.warn(`[auth][guest] Invalid or expired guest token rejected; issuing a new one`)
      }
      token = await _make_guest_token()
      issuedNew = true
      logger.debug(`[auth][guest] Guest token conceded`)
    }

    if (issuedNew || !ctx.cookies.get("token")) {
      const cookieOpts = _get_cookie_properties(session)
      ctx.cookies.set("token", token, cookieOpts)
    }

    ctx.session = {
      user: {
        name: "guest"
      },
      authenticated: true,
      auth_method: "guest",
      token
    }

    await next()
  }

  app.use(guest_auth_middleware)
}

export { init_guest_auth_middleware }
