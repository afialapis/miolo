import Joi from "joi"
import { miolo_schemas, with_miolo_input_schema } from "miolo"
import { db_todo_find } from "./find.mjs"

const { req_int } = miolo_schemas

async function _db_todo_delete(ctx, params) {
  const uid = ctx?.session?.user?.id
  ctx.miolo.logger.verbose(`[db_todo_delete] id: ${params.id} (uid: ${uid ?? "sys"})`)

  const conn = await ctx.miolo.db.get_connection()
  // TODO : handle transactions
  const options = { transaction: undefined }

  const Todo = await conn.get_model("todo")

  const todo = await db_todo_find(ctx, { filter: { id: params.id } })

  if (todo == null) {
    throw new Error(
      `[db_todo_delete] Trying to delete a todo that does not exist or is not allowed`
    )
  }

  await Todo.delete({ id: params.id, ...(uid !== undefined ? { created_by: uid } : {}) }, options)
  return params.id
}

const todo_delete_schema = Joi.object({
  id: req_int
})

export const db_todo_delete = with_miolo_input_schema(_db_todo_delete, todo_delete_schema)
