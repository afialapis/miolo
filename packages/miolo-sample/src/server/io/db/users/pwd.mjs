import { miolo_crypt } from "miolo"

export async function db_find_active_user_by_email(miolo, email) {
  const conn = await miolo.db.get_connection()
  const options = { transaction: undefined }

  const query = `
    SELECT id, email, name
      FROM account
     WHERE (email = $1 OR username = $1)
       AND COALESCE(active, 1) = 1`

  return await conn.selectOne(query, [email], options)
}

export async function db_password_set(miolo, uid, newPassword) {
  if (!Number.isInteger(uid) || uid <= 0) {
    return { ok: false, msg: "Usuario inválido" }
  }

  const conn = await miolo.db.get_connection()
  try {
    const query = "UPDATE account SET password = $1 WHERE id = $2 AND COALESCE(active, 1) = 1"
    const pwd = await miolo_crypt.hashPassword(newPassword)
    await conn.execute(query, [pwd, uid])
    return { ok: true, msg: "Contraseña modificada correctamente" }
  } catch (err) {
    miolo.logger.error(`[db_password_set] Error updating password for uid ${uid}: ${err}`)
    return { ok: false, msg: "Error al modificar la contraseña" }
  }
}

export async function db_password_change(miolo, uid, passwords) {
  if (!Number.isInteger(uid) || uid <= 0) {
    return { ok: false, msg: "Credenciales incorrectas" }
  }

  if (!passwords?.current || !passwords?.new) {
    return { ok: false, msg: "Datos de contraseña incompletos" }
  }

  if (passwords.current === passwords.new) {
    return { ok: false, msg: "La contraseña nueva no puede ser igual a la actual" }
  }

  const conn = await miolo.db.get_connection()
  // TODO : handle transactions
  const options = { transaction: undefined }

  const query = `
    SELECT id, password
      FROM account
     WHERE id = $1
       AND COALESCE(active, 1) = 1`

  const data = await conn.selectOne(query, [uid], options)

  if (!data?.id) {
    return { ok: false, msg: "Credenciales incorrectas" }
  }

  const { valid } = await miolo_crypt.verifyPassword(passwords.current, data.password)
  if (!valid) {
    return { ok: false, msg: "Contraseña actual incorrecta" }
  }

  return await db_password_set(miolo, data.id, passwords.new)
}
