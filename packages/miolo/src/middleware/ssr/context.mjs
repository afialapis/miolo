const SENSITIVE_USER_KEY_RE =
  /pass(word|wd|phrase)?|pwd|secret|salt|private[_-]?key|api[_-]?key|totp|otp|reset[_-]?token|refresh[_-]?token|access[_-]?token/i

function _sanitize_user_for_ssr(user) {
  if (!user || typeof user !== "object") {
    return user
  }
  const safe = {}
  for (const [key, val] of Object.entries(user)) {
    if (!SENSITIVE_USER_KEY_RE.test(key)) {
      safe[key] = val
    }
  }
  return safe
}

// context builder
export const ssr_context_builder_make = (_app, _ssrConfig) => {
  const ssr_build_context = (ctx, config, ssr_data) => {
    const isAuthed = ctx?.session?.authenticated === true
    const user = _sanitize_user_for_ssr(ctx?.session?.user)

    const context = {
      config,
      user,
      authenticated: isAuthed,
      ssr_data: ssr_data,
      extra: ctx?.extra
    }

    return context
  }

  return ssr_build_context
}
