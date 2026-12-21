const SENSITIVE_KEY_RE =
  /pass(word|wd|phrase)?|pwd|secret|token|auth(orization)?|cookie|api[_-]?key|private[_-]?key|credit[_-]?card|cvv|oauth_.*state|session[_-]?id|external[_-]?key|^sid$|csrf|xsrf|jwt|bearer|salt|otp|totp/i

export const REDACTED_VALUE = "[REDACTED]"

export function sanitize_log_str(value, maxLen = 500) {
  if (value === null || value === undefined) {
    return ""
  }
  const str = String(value)
  let out = ""
  let i = 0
  while (i < str.length && out.length < maxLen) {
    const code = str.charCodeAt(i)
    // Strip ANSI escape sequences: ESC [ ... <final byte 0x40-0x7e>
    if (code === 0x1b && str.charCodeAt(i + 1) === 0x5b) {
      i += 2
      while (i < str.length) {
        const c = str.charCodeAt(i)
        i += 1
        if (c >= 0x40 && c <= 0x7e) {
          break
        }
      }
      continue
    }
    if (code === 0x0a || code === 0x0d || code === 0x09) {
      out += " "
    } else if (code >= 0x20 && code !== 0x7f) {
      out += str[i]
    }
    i += 1
  }
  return str.length > maxLen ? `${out}...` : out
}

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

  if (typeof value.pipe === "function") {
    return "[Stream]"
  }

  const out = Object.create(null)
  for (const key of Object.keys(value)) {
    let matchesExtra = false
    if (extraPattern instanceof RegExp) {
      extraPattern.lastIndex = 0
      matchesExtra = extraPattern.test(key)
    }
    if (SENSITIVE_KEY_RE.test(key) || matchesExtra) {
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
  if (typeof value === "string") {
    const clean =
      typeof maxLen === "number" && value.length > maxLen ? `${value.slice(0, maxLen)}...` : value
    return JSON.stringify(clean)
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
