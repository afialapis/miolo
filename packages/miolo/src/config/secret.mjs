import crypto from "node:crypto"

const MIN_SECRET_LENGTH = 32
const MIN_UNIQUE_CHARS = 8

const UNSAFE_SECRETS = new Set([
  "00000000-0000-0000-0000-000000000000",
  "super_secret_key_kere",
  "super_salty_yes?",
  "*secret*",
  "miolo_unsafe_secret",
  "secret",
  "changeme"
])

export function is_unsafe_session_secret(secret) {
  if (typeof secret !== "string") {
    return true
  }
  const trimmed = secret.trim()
  if (trimmed.length < MIN_SECRET_LENGTH) {
    return true
  }
  if (UNSAFE_SECRETS.has(trimmed.toLowerCase())) {
    return true
  }
  if (new Set(trimmed).size < MIN_UNIQUE_CHARS) {
    return true
  }
  return false
}

export function resolve_session_secret(secret, logger = undefined, label = "session") {
  const isProd = process.env.NODE_ENV === "production"
  const unsafe = is_unsafe_session_secret(secret)

  if (unsafe) {
    const msg =
      `[${label}] Unsafe or missing session.secret (must be at least ${MIN_SECRET_LENGTH} characters with sufficient entropy and not a default placeholder). ` +
      `Configure MIOLO_SESSION_SECRET with a strong random value.`

    if (isProd) {
      logger?.error?.(msg)
      throw new Error(msg)
    }

    logger?.warn?.(`${msg} Using an ephemeral random secret for non-production.`)
    return crypto.randomBytes(32).toString("hex")
  }

  return secret
}
