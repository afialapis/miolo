const SENSITIVE_KEY_RE =
  /pass(word|wd|phrase)?|pwd|secret|token|auth(orization)?|cookie|api[_-]?key|private[_-]?key|credit[_-]?card|cvv|oauth_.*state/i

export const REDACTED_VALUE = "[REDACTED]"

export function redact_sensitive(value, extraPattern = undefined, _seen = new WeakSet()) {
  if (value === null || value === undefined || typeof value !== "object") {
    return value
  }

  if (_seen.has(value)) {
    return "[Circular]"
  }
  _seen.add(value)

  if (Array.isArray(value)) {
    return value.map((item) => redact_sensitive(item, extraPattern, _seen))
  }

  if (value instanceof Date) {
    return value.toISOString()
  }

  if (Buffer.isBuffer(value)) {
    return `[Buffer(${value.length})]`
  }

  const out = {}
  for (const key of Object.keys(value)) {
    if (SENSITIVE_KEY_RE.test(key) || (extraPattern instanceof RegExp && extraPattern.test(key))) {
      out[key] = REDACTED_VALUE
    } else {
      out[key] = redact_sensitive(value[key], extraPattern, _seen)
    }
  }
  return out
}

export function safe_stringify_redacted(value, maxLen = undefined) {
  if (value === undefined) {
    return ""
  }
  let str
  try {
    const redacted = redact_sensitive(value)
    str = JSON.stringify(redacted) ?? ""
  } catch (_) {
    str = "[Unserializable]"
  }
  if (typeof maxLen === "number" && str.length > maxLen) {
    return `${str.slice(0, maxLen)}...`
  }
  return str
}

export function mask_secret_id(id, visiblePrefix = 6) {
  if (typeof id !== "string" || id.length === 0) {
    return ""
  }
  if (id.length <= visiblePrefix) {
    return REDACTED_VALUE
  }
  return `${id.slice(0, visiblePrefix)}...`
}
