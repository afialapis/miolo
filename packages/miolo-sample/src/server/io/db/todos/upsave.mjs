import Joi from "joi"
import { miolo_schemas, with_miolo_input_schema } from "miolo"

const { bool_null, opt_int, opt_str_null } = miolo_schemas

async function _db_todo_upsave(ctx, params) {
  const uid = ctx?.session?.user?.id
  ctx.miolo.logger.verbose(`[db_todo_upsave] id: ${params?.id || "new"} (uid: ${uid ?? "sys"})`)

  const conn = await ctx.miolo.db.get_connection()
  // TODO : handle transactions
  const options = { transaction: undefined }

  const Todo = await conn.get_model("todo")

  let tid = params?.id
  if (params?.id !== undefined) {
    const updateData = {
      ...params,
      ...(uid !== undefined ? { last_update_by: uid } : {})
    }
    const whereFilter = {
      id: params.id,
      ...(uid !== undefined ? { created_by: uid } : {})
    }
    const nrecs = await Todo.update(updateData, whereFilter, options)
    if (nrecs === 0) {
      throw new Error(`[db_todo_upsave] Todo ${params.id} not found or not allowed`)
    }
    ctx.miolo.logger.verbose(`[db_todo_upsave] Updated ${nrecs} todos`)
  } else {
    const insertData = {
      ...params,
      ...(uid !== undefined ? { created_by: uid, last_update_by: uid } : {})
    }
    tid = await Todo.insert(insertData, options)
    ctx.miolo.logger.verbose(`[db_todo_upsave] Inserted todo with id ${tid}`)
  }

  return { ...params, id: tid }
}

const todo_upsave_schema = Joi.object({
  id: opt_int,
  description: opt_str_null,
  done: bool_null
})

export const db_todo_upsave = with_miolo_input_schema(_db_todo_upsave, todo_upsave_schema)
