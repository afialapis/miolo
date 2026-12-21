import Joi from "joi"
import { miolo_db_make_filter, miolo_schemas, with_miolo_input_schema } from "miolo"

const { bool_null, opt_int, opt_str_null } = miolo_schemas

/**
 * filter: {
 *    id / todo_id
 *    description
 *    done
 * }
 * options {
 *    limit : optional int
 * }
 */
async function _db_todo_read(ctx, { filter, options }) {
  try {
    const uid = ctx?.session?.user?.id
    const scopedFilter = {
      ...(filter || {}),
      ...(uid !== undefined ? { created_by: uid } : {})
    }

    ctx.miolo.logger.verbose(
      `[db_todo_read] Reading todos with filter: ${JSON.stringify(scopedFilter)} and options ${JSON.stringify(options)}`
    )

    const conn = await ctx.miolo.db.get_connection()

    const [where, values] = miolo_db_make_filter(
      scopedFilter,
      {
        todo_id: { alias: "t.id" },
        description: { alias: "t.description", contains: true },
        done: { alias: "t.done", coalesce: false },
        created_by: { alias: "t.created_by" }
      },
      {
        fields: ["id", "todo_id", "description", "done", "created_by"]
      }
    )

    let query = `
      SELECT *
        FROM todo AS t
       ${where}`

    if (options?.limit !== undefined) {
      values.push(options.limit)
      query += ` LIMIT $${values.length}`
    }

    const todos = await conn.select(query, values)

    ctx.miolo.logger.verbose(`[db_todo_read] Read ${todos.length} todos`)

    return todos
  } catch (error) {
    ctx.miolo.logger.error(`[db_todo_read] Error reading todos: ${error}`)
    return []
  }
}

/**
 * filter: {
 *    id / todo_id
 *    description
 *    done
 * }
 */

const todo_read_schema = Joi.object({
  filter: Joi.object({
    id: opt_int,
    todo_id: opt_int,
    description: opt_str_null,
    done: bool_null
  }),
  options: Joi.object({
    limit: Joi.number().integer().min(1).max(1000).optional().empty(null)
  })
})

export const db_todo_read = with_miolo_input_schema(_db_todo_read, todo_read_schema)
