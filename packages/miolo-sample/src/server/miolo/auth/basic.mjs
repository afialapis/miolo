import { db_auth_user } from "#server/io/db/users/auth.mjs"

const local_auth_user = async (username, password, ctx) => {
  const [user] = await db_auth_user(ctx.miolo, username, password)

  return user
}

export default {
  auth_user: local_auth_user,
  realm: undefined, // 'demo.app'
  paths: ["/crud", "/api"]
}
