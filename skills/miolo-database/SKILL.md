---
name: miolo-database
description: Database query patterns and organization for miolo applications. Use when creating database queries, organizing io/db structure, using miolo_db_make_filter, writing parameterized SQL, or configuring calustra models/triggers in miolo apps. For validation schemas, see miolo-schemas skill.
---

# Miolo Database Patterns

Database query organization, parameterized SQL filtering, and Calustra model patterns for miolo applications using PostgreSQL.

## Database Layer Organization

All database queries live in `src/server/io/db/`, organized by domain:

```
src/server/io/db/
├── triggers/          # Calustra table triggers (e.g. user.mjs for scrypt hashing)
├── users/             # User queries (auth.mjs, pwd.mjs, save.mjs)
├── todos/             # Feature queries (read.mjs, upsave.mjs, delete.mjs, toggle.mjs)
└── [feature]/         # Additional feature queries
```

**Naming conventions:**
- Functions start with `db_` (format: `db_[domain]_[action]`, e.g. `db_todo_read`, `db_todo_upsave`).
- Wrap exported `db_*` functions with `with_miolo_input_schema` (private implementation prefixed with `_db_`).

## Safe Dynamic Filtering with `miolo_db_make_filter`

Always import `miolo_db_make_filter` (and `miolo_escape_ilike` if needed) from `"miolo"` instead of building custom filter helpers:

```javascript
// src/server/io/db/todos/read.mjs
import Joi from "joi"
import { miolo_db_make_filter, miolo_schemas, with_miolo_input_schema } from "miolo"

const { bool_null, opt_int, opt_str_null } = miolo_schemas

async function _db_todo_read(ctx, { filter, options }) {
  // Always scope queries to the authenticated user to prevent IDOR
  const uid = ctx?.session?.user?.id
  const scopedFilter = {
    ...(filter || {}),
    ...(uid !== undefined ? { created_by: uid } : {})
  }

  const conn = await ctx.miolo.db.get_connection()

  const [where, values] = miolo_db_make_filter(
    scopedFilter,
    {
      todo_id: { alias: "t.id" },
      description: { alias: "t.description", contains: true }, // Safe escaped ILIKE
      done: { alias: "t.done", coalesce: false },
      created_by: { alias: "t.created_by" }
    },
    {
      // REQUIRED allowlist of permitted filter keys (throws if omitted/empty)
      fields: ["id", "todo_id", "description", "done", "created_by"]
    }
  )

  let query = `
    SELECT *
      FROM todo AS t
     ${where}`

  // ALWAYS parameterize LIMIT (never string-interpolate)
  if (options?.limit !== undefined) {
    values.push(options.limit)
    query += ` LIMIT $${values.length}`
  }

  return await conn.select(query, values)
}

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
```

### `miolo_db_make_filter(filter, modifiers, options)` Rules

- **`options.fields` is mandatory:** Throws an error if omitted or empty; unlisted keys in `filter` are silently ignored (prevents SQL injection).
- **Use `contains: true` for substring search:** Generates `ILIKE $N ESCAPE '\'` with `%`, `_`, and `\` escaped via `miolo_escape_ilike`. Never use `op: "~*"` on untrusted user input (ReDoS / regex error risk).
- **Modifiers:** `{ alias, coalesce, op, contains }`. Column names, aliases, operators (`=`, `!=`, `<>`, `<`, `<=`, `>`, `>=`, `LIKE`, `ILIKE`, etc.), and `coalesce` defaults are strictly validated.
- **Arrays:** Automatically generate `IN ($N:csv)` for `=` (or `NOT IN ($N:csv)` for `!=`/`<>`). Incompatible operators with arrays throw an error.
- **`startWithWhere`:** Defaults to `true`; pass `{ fields: [...], startWithWhere: false }` to append `AND ...` onto an existing `WHERE`.

## CRUD Operations with Calustra Models

### Insert / Update (Upsave)

```javascript
import Joi from "joi"
import { miolo_schemas, with_miolo_input_schema } from "miolo"

const { bool_false, opt_int, req_str } = miolo_schemas

async function _db_todo_upsave(ctx, { id, description, done }) {
  const uid = ctx?.session?.user?.id
  const conn = await ctx.miolo.db.get_connection()
  const Todo = await conn.get_model("todo")
  const options = { transaction: undefined }

  if (id !== undefined) {
    // Always include created_by: uid in the WHERE filter to enforce ownership
    const nrecs = await Todo.update(
      { description, done, last_update_by: uid },
      { id, created_by: uid },
      options
    )
    return nrecs > 0 ? id : undefined
  }

  return await Todo.insert({ description, done, created_by: uid }, options)
}

export const db_todo_upsave = with_miolo_input_schema(
  _db_todo_upsave,
  Joi.object({ id: opt_int, description: req_str, done: bool_false })
)
```

### Delete (with `req_int` + Ownership Check)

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

## Database Configuration

Configured in `src/server/miolo/db.mjs` (connection defaults come from `MIOLO_DB_*` env vars in `defaults.mjs`):

```javascript
import userTriggers from "#server/io/db/triggers/user.mjs"

export default {
  options: {
    tables: [
      {
        name: "account",
        useDateFields: true,
        triggers: userTriggers
      },
      {
        name: "todo",
        useDateFields: true
      }
    ]
  }
}
```

> **Note:** `useUserFields` (`created_by`, `last_update_by`) is configured on CRUD routes in `src/server/miolo/routes/crud.mjs`, not in `db.mjs`.

Standard `.env` variables:

```dotenv
MIOLO_DB_DIALECT=postgres
MIOLO_DB_DATABASE=my_app
MIOLO_DB_HOST=localhost
MIOLO_DB_DOCKER_HOST=postgres
MIOLO_DB_PORT=5432
MIOLO_DB_USER=postgres
MIOLO_DB_PASSWORD=strong_password
MIOLO_DB_POOL_MAX=5
MIOLO_DB_POOL_MIN=0
MIOLO_DB_POOL_IDLE_TIMEOUT_MS=10000
```

## Best Practices

1. **Always parameterize** — Including `LIMIT $N`; never interpolate user input into SQL.
2. **Always enforce ownership** — Scope `SELECT`, `UPDATE`, and `DELETE` by `ctx.session.user.id` (unless a server-verified admin role applies).
3. **Use `req_int` for required IDs** — Never use `opt_int` on `delete`/`toggle`/`update` schemas.
4. **Use `miolo_db_make_filter`** — Always specify an explicit `options.fields` allowlist and `contains: true` for text search.
5. **Keep SQL in `io/db/`** — Never write raw SQL in route handlers.
6. **Never commit production credentials** — Keep seed SQL files development-only.
