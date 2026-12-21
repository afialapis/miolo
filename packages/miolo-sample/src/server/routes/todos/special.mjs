import { intre_now } from "intre"
import { ch_todo_invalidate } from "#server/io/cache/todos.mjs"

export async function r_todo_count_last_hours(ctx, params) {
  const uid = ctx.session?.user?.id
  ctx.miolo.logger.verbose(
    `[r_todo_count_last_hours] Counting last ${params.hours} hours todos for uid ${uid}... `
  )

  const conn = await ctx.miolo.db.get_connection()
  // TODO : handle transactions
  const options = { transaction: undefined }

  const one_hour_ago = intre_now() - 60 * 60 * parseInt(params.hours, 10)

  const query = `
    SELECT COUNT(1) as cnt
      FROM todo
     WHERE created_at >= $1
       AND created_by = $2`

  const data = await conn.select(query, [one_hour_ago, uid], options)
  const res = data[0].cnt

  ctx.miolo.logger.verbose(
    `[r_todo_count_last_hours] Counted last ${params.hours} hours todos: ${res} `
  )

  return { ok: true, data: { count: res } }
}

export async function r_todo_insert_fake(ctx, params) {
  const uid = ctx.session?.user?.id
  ctx.miolo.logger.verbose(`[r_todo_insert_fake] Inserting fake todo for uid ${uid}... `)

  const conn = await ctx.miolo.db.get_connection()
  // TODO : handle transactions
  const options = { transaction: undefined }

  const Todos = await conn.get_model("todo")

  const d = {
    description: "Fake todo",
    done: params?.done === true,
    created_by: uid,
    last_update_by: uid
  }
  const tid = await Todos.insert(d, options)

  await ch_todo_invalidate(ctx)

  ctx.miolo.logger.verbose(`[r_todo_insert_fake] Inserted fake todo with id ${tid}`)

  return { ok: true, data: { id: tid } }
}
