import { db_todo_read } from "#server/io/db/todos/read.mjs"
import { COMMON_CACHE_NS } from "#server/miolo/cache/ns.mjs"

function _todo_cache_key(ctx) {
  const uid = ctx?.session?.user?.id
  return uid !== undefined ? `todos:user:${uid}` : "todos"
}

export async function ch_todo_read(ctx, params) {
  const cacheKey = _todo_cache_key(ctx)
  ctx.miolo.logger.verbose(`[cache][todo] Reading todos (${cacheKey})`)

  const todos = await ctx.miolo.cache.item_get_or_set_json(COMMON_CACHE_NS, cacheKey, async () => {
    const filter = {}
    const options = {}
    return await db_todo_read(ctx, { filter, options })
  })

  if (params?.options?.limit) {
    return todos.slice(0, params.options.limit)
  }

  return todos
}

export async function ch_todo_find(ctx, params) {
  ctx.miolo.logger.verbose(`[cache][todo] Finding todo`)

  const todos = await ch_todo_read(ctx)

  return todos.find((todo) => todo.id === params?.filter?.id)
}

export async function ch_todo_invalidate(ctx) {
  const uid = ctx?.session?.user?.id
  const cacheKey = _todo_cache_key(ctx)
  ctx.miolo.logger.verbose(`[cache][todo] Invalidating todos cache (${cacheKey})`)
  await ctx.miolo.cache.item_unset(COMMON_CACHE_NS, cacheKey, { version: false })
  await ctx.miolo.ssr.invalidate(ctx, "todos", {
    excludeCurrent: true,
    ...(uid !== undefined ? { userIds: [uid] } : {})
  })
}
