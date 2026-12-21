async function checkTodoOwnership(ctx) {
  const uid = ctx?.session?.user?.id
  if (!uid) {
    return false
  }

  // Scope read queries to the authenticated user
  if (ctx.method === "GET") {
    const parsed = new URL(ctx.request.url, "http://miolo.local")
    if (ctx.path.endsWith("/find")) {
      const id = Number(parsed.searchParams.get("id"))
      if (!Number.isInteger(id) || id <= 0) {
        return false
      }
      const conn = await ctx.miolo.db.get_connection()
      const row = await conn.selectOne("SELECT created_by FROM todo WHERE id = $1", [id], {})
      return row?.created_by === uid
    }
    parsed.searchParams.set("created_by", String(uid))
    ctx.request.url = `${parsed.pathname}${parsed.search}`
    return true
  }

  // On update/delete, verify the target record belongs to the authenticated user
  if (ctx.path.endsWith("/update") || ctx.path.endsWith("/delete")) {
    const id = Number(ctx.request.body?.id)
    if (!Number.isInteger(id) || id <= 0) {
      return false
    }
    const conn = await ctx.miolo.db.get_connection()
    const row = await conn.selectOne("SELECT created_by FROM todo WHERE id = $1", [id], {})
    if (row?.created_by !== uid) {
      return false
    }
  }

  return true
}

export default [
  {
    prefix: "/crud",
    auth: {
      require: true,
      action: "error",
      error_code: 401
    },
    routes: [
      {
        name: "todo",
        mode: "rw",
        useUserFields: {
          use: true,
          fieldNames: {
            created_by: "created_by",
            last_update_by: "last_update_by"
          }
        },
        before: checkTodoOwnership
      }
    ]
  }
]
