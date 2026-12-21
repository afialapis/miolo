const ALLOWED_PROFILE_FIELDS = ["name"]

export async function db_user_save(miolo, uid, profileData) {
  if (!Number.isInteger(uid) || uid <= 0) {
    throw new Error("Invalid user id")
  }

  const safeUpdate = {}
  for (const field of ALLOWED_PROFILE_FIELDS) {
    if (profileData?.[field] !== undefined) {
      safeUpdate[field] = profileData[field]
    }
  }

  if (Object.keys(safeUpdate).length === 0) {
    return uid
  }

  const conn = await miolo.db.get_connection()
  // TODO : handle transactions
  const options = { transaction: undefined }
  const User = await conn.get_model("account")

  await User.update(safeUpdate, { id: uid }, options)
  return uid
}
