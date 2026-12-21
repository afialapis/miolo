import { miolo_crypt } from "miolo"
import {
  db_find_active_user_by_email,
  db_password_change,
  db_password_set
} from "#server/io/db/users/pwd.mjs"
import { db_user_save } from "#server/io/db/users/save.mjs"
import { COMMON_CACHE_NS } from "#server/miolo/cache/ns.mjs"

const PASSWORD_RESET_TTL_MS = 30 * 60 * 1000 // 30 minutes

export async function r_forgot(ctx, params) {
  const logger = ctx.miolo.logger
  const { email } = params

  // Always return the same generic response to prevent user enumeration
  const genericResponse = {
    ok: true,
    data: {
      msg: "Si el correo existe, recibirás instrucciones para restablecer tu contraseña."
    }
  }

  try {
    const user = await db_find_active_user_by_email(ctx.miolo, email)
    if (!user?.id) {
      return genericResponse
    }

    const rawToken = miolo_crypt.generateToken(32)
    const tokenHash = miolo_crypt.sha256(rawToken)
    const cache = await ctx.miolo.cache.get_cache(COMMON_CACHE_NS)
    if (cache) {
      await cache.setItem(
        `pwd-reset:${tokenHash}`,
        JSON.stringify({ uid: user.id, expiresAt: Date.now() + PASSWORD_RESET_TTL_MS })
      )
    }

    const resetPath = `/page/reset-password?token=${rawToken}`
    const emailer = ctx.miolo.emailer
    const mail = {
      to: user.email,
      subject: "miolo-sample: Restablecer contraseña",
      text: `Has solicitado restablecer tu contraseña.
Usa el siguiente enlace (válido durante 30 minutos y de un solo uso):
${resetPath}

Si no realizaste esta solicitud, ignora este mensaje.`
    }

    const info = await emailer.send(mail)
    if (info?.ok) {
      logger.info(`[r_forgot] Password reset token sent for uid ${user.id}`)
    }
  } catch (error) {
    logger.error(`[r_forgot] Error generating password reset token: ${error}`)
  }

  return genericResponse
}

export async function r_reset_password(ctx, params) {
  const logger = ctx.miolo.logger
  const { token, password } = params

  const tokenHash = miolo_crypt.sha256(token)
  const cacheKey = `pwd-reset:${tokenHash}`
  const cache = await ctx.miolo.cache.get_cache(COMMON_CACHE_NS)

  if (!cache) {
    return { ok: false, error: "Servicio no disponible" }
  }

  const rawRecord = await cache.getItem(cacheKey)
  // Always consume token immediately (single-use)
  await cache.unsetItem(cacheKey)

  let record
  try {
    record = rawRecord ? JSON.parse(rawRecord) : undefined
  } catch (_) {}

  if (!record?.uid || typeof record.expiresAt !== "number" || record.expiresAt < Date.now()) {
    return { ok: false, error: "Token inválido o caducado" }
  }

  const { ok, msg } = await db_password_set(ctx.miolo, record.uid, password)
  if (!ok) {
    return { ok: false, error: msg }
  }

  logger.info(`[r_reset_password] Password reset completed for uid ${record.uid}`)
  return { ok: true, data: { msg } }
}

export async function r_change_password(ctx, params) {
  const logger = ctx.miolo.logger
  const uid = ctx.session?.user?.id

  if (!uid) {
    ctx.status = 401
    return { ok: false, error: "Not authorized" }
  }

  const { ok, msg } = await db_password_change(ctx.miolo, uid, params.passwords)

  if (!ok) {
    return { ok: false, error: msg }
  }

  logger.info(`[r_change_password] Changed password for uid ${uid}`)
  return { ok: true, data: { msg } }
}

export async function r_user_save(ctx, params) {
  const uid = ctx.session?.user?.id

  if (!uid) {
    ctx.status = 401
    return { ok: false, error: "Not authorized" }
  }

  const res = await db_user_save(ctx.miolo, uid, { name: params.name })
  return { ok: true, data: { id: res } }
}
