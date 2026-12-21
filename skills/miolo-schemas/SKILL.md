---
name: miolo-schemas
description: Joi validation schemas and patterns for miolo applications. Use when implementing request/parameter validation for routes or database functions, using miolo_schemas presets, or using with_miolo_input_schema and with_miolo_output_schema wrappers.
---

# Miolo Validation Schemas

Joi validation schema patterns for miolo routes and database functions.

## Built-in Presets: `miolo_schemas`

Import reusable Joi presets directly from `"miolo"` (frozen object):

```javascript
import Joi from "joi"
import { miolo_schemas } from "miolo"

const {
  req_int,        // Joi.number().integer().required()
  opt_int,        // Joi.number().integer().optional().empty(null)
  opt_int_null,   // Joi.number().integer().optional().allow(null)
  opt_int_or_arr, // integer or array of integers, optional
  opt_float,      // Joi.number().optional().empty(null)
  opt_float_null, // Joi.number().optional().allow(null)
  req_str,        // Joi.string().required()
  opt_str,        // Joi.string().optional().empty(null)
  opt_str_null,   // Joi.string().optional().allow(null)
  bool_false,     // Joi.boolean().optional().default(false)
  bool_true,      // Joi.boolean().optional().default(true)
  bool_null       // Joi.boolean().optional().allow(null)
} = miolo_schemas
```

For app-specific presets (UUIDs, emails, enums, pagination), extend them in `src/server/utils/schema.mjs`.

## Using Schemas in Routes (`schema: { input, output }`)

Route definitions accept inline `schema.input` and `schema.output`:

```javascript
import Joi from "joi"

export default [
  {
    prefix: "api",
    auth,
    routes: [
      {
        method: "POST",
        url: "/user/save",
        callback: r_user_save,
        schema: {
          // Strict allowlist of editable fields (blocks mass assignment of id/role/password)
          input: Joi.object({
            name: Joi.string().trim().min(1).max(120).required()
          })
        }
      },
      {
        method: "GET",
        url: "/todo/last_hours",
        callback: r_todo_count_last_hours,
        schema: {
          input: Joi.object({
            hours: Joi.number().min(1).max(24).required()
          }),
          // Inline `schema.output` validates `ctx.body.data` (NOT the outer `{ ok, data }` envelope)
          output: Joi.object({
            count: Joi.number().required()
          })
        }
      }
    ]
  }
]
```

### Important Route Schema Behavior

- **Fail-closed on missing input:** Even on `GET`/`DELETE` requests with no `?` query string (`ctx.request.body === undefined`), `Joi.object(...)` schemas validate against `{}` so required fields are strictly enforced and rejected with **HTTP 400**.
- **Output stripping:** Inline `schema.output` validates `ctx.body.data` with `{ stripUnknown: true }`, removing unexpected properties automatically. On validation failure, miolo returns **HTTP 500** (`"Internal Server Error"` in production, hiding internal details).

## Function Wrappers: `with_miolo_input_schema` and `with_miolo_output_schema`

Wrap `db_*` functions (and optionally route handlers) so parameters are validated regardless of caller:

```javascript
import Joi from "joi"
import { miolo_schemas, with_miolo_input_schema } from "miolo"

const { req_int } = miolo_schemas

async function _db_todo_delete(ctx, { id }) {
  const uid = ctx?.session?.user?.id
  const conn = await ctx.miolo.db.get_connection()
  const Todo = await conn.get_model("todo")
  return await Todo.delete({ id, created_by: uid }, { transaction: undefined })
}

export const db_todo_delete = with_miolo_input_schema(
  _db_todo_delete,
  Joi.object({ id: req_int })
)
```

When using `with_miolo_output_schema` directly on a route handler (instead of inline `route.schema.output`), remember it wraps the handler's full return object (`{ ok, data }`):

```javascript
import Joi from "joi"
import { with_miolo_input_schema, with_miolo_output_schema } from "miolo"

callback: with_miolo_output_schema(
  with_miolo_input_schema(
    r_todo_insert_fake,
    Joi.object({ done: Joi.bool().optional().default(false) })
  ),
  Joi.object({
    ok: Joi.bool(),
    data: Joi.object({ id: Joi.number() })
  })
)
```

## Security Best Practices

1. **Always define strict allowlist schemas on mutations** — Prevents mass assignment (e.g. overwriting `id`, `role`, `active`, `password`, `google_id`).
2. **Use `req_int` for required IDs** — Never use `opt_int` on `delete`/`update`/`toggle` inputs.
3. **Bound string lengths and numeric ranges** — Add `.max(...)` on strings (e.g. `max(256)` for passwords/emails) and `.min(1).max(1000)` on `limit`.
4. **Private + wrapped pattern** — Define `_db_*` internally and export `with_miolo_input_schema(_db_*, schema)`.
5. **Strip unknown output fields** — Use `schema.output` on sensitive endpoints so internal DB columns never leak to clients.
