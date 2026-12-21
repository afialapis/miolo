import Joi from "joi"
import { miolo_schemas, with_miolo_input_schema } from "miolo"
import { db_todo_find } from "./find.mjs"
import { db_todo_upsave } from "./upsave.mjs"

const { bool_null, req_int } = miolo_schemas

async function _db_todo_toggle(ctx, params) {
  ctx.miolo.logger.verbose(`[db_todo_toggle] Toggling todo with tid ${params.id}`)

  const todo = await db_todo_find(ctx, { filter: { id: params.id } })

  if (todo == null) {
    throw new Error(
      `[db_todo_toggle] Trying to toggle a todo that does not exist or is not allowed`
    )
  }

  const done = !todo.done

  const todo_data = {
    id: parseInt(params.id, 10),
    done
  }

  await db_todo_upsave(ctx, todo_data)

  ctx.miolo.logger.verbose(`[db_todo_toggle] Toggled todo with tid ${params.id}`)

  return done
}

const todo_toggle_schema = Joi.object({
  id: req_int,
  done: bool_null
})

export const db_todo_toggle = with_miolo_input_schema(_db_todo_toggle, todo_toggle_schema)
