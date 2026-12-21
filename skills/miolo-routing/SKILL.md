---
name: miolo-routing
description: API and CRUD routing patterns for miolo applications. Use when creating or modifying API endpoints, configuring CRUD routes, setting auth/before/after hooks, or structuring server-side route handlers in miolo apps. For validation schemas, see miolo-schemas skill.
---

# Miolo Routing Patterns

Standard patterns for creating Queries (API) and CRUD routes in miolo applications.

## Route Organization

```
src/server/
├── miolo/routes/
│   └── crud.mjs       # Auto-generated CRUD table routes
└── routes/
    ├── index.mjs      # Queries/API route registration array
    ├── users/         # User endpoints (user.mjs)
    ├── todos/         # Feature endpoints (read.mjs, mod.mjs, special.mjs)
    └── [feature]/     # Additional feature routes
```

## Queries (API) Route Registration

Register API routes in `src/server/routes/index.mjs`. **Authentication is required by default (`require: true`)**; for JSON APIs, always use `action: "error", error_code: 401` (never `action: "redirect"`):

```javascript
import Joi from "joi"
import { r_item_list, r_item_find } from "./items/read.mjs"
import { r_item_upsave, r_item_delete } from "./items/mod.mjs"

const auth = {
  require: true,
  action: "error",
  error_code: 401
}

export default [
  {
    prefix: "api",
    auth, // Default auth for all routes in this group
    routes: [
      // Explicitly opt out for public routes
      {
        method: "POST",
        url: "/user/forgot",
        auth: { require: false },
        callback: r_forgot,
        schema: {
          input: Joi.object({
            email: Joi.string().trim().email().max(254).required()
          })
        }
      },

      // Protected routes (inherit group auth -> HTTP 401 when unauthenticated)
      { method: "GET", url: "/item/list", callback: r_item_list },
      { method: "GET", url: "/item/find", callback: r_item_find },
      { method: "POST", url: "/item/upsave", callback: r_item_upsave },
      { method: "POST", url: "/item/delete", callback: r_item_delete }
    ]
  }
]
```

**Auth options:**
- `require`: `true` (default), `false` (public), or `"read-only"` (allows `GET`/`HEAD`, requires auth on any non-GET/HEAD method).
- `action`: `"error"` (recommended for APIs/CRUD — throws `error_code`, default `401`) or `"redirect"` (only for browser navigation endpoints).
- `before`: single async function or array of functions `(ctx) => boolean | [boolean, msg]`. Returning `false` aborts the route with **HTTP 403**.
- `after`: single async function or array of functions `(ctx, body) => modifiedBody`.

## Creating Route Handlers

Route handlers receive `(ctx, params)` and return `{ ok: true, data }` or `{ ok: false, error }`:

```javascript
import { db_item_read } from "#server/io/db/items/read.mjs"

export async function r_item_list(ctx, params) {
  try {
    ctx.miolo.logger.info("[r_item_list] Fetching items")
    const items = await db_item_read(ctx, params)
    return { ok: true, data: items }
  } catch (error) {
    ctx.miolo.logger.error(`[r_item_list] Error: ${error}`)
    return { ok: false, error: "Could not load items" }
  }
}
```

**Handler conventions:**
- Prefix function names with `r_`.
- Always derive the acting user from `ctx.session.user.id` (never trust a client-supplied `user_id` or `id` for profile/password mutations!).
- Keep handlers thin — place SQL in `io/db/` and caching in `io/cache/`.
- Unexpected thrown errors return HTTP `500` with generic `"Internal Server Error"` in production.

### Inline Route Validation

```javascript
{
  url: "/todo/last_hours",
  method: "GET",
  auth,
  callback: r_todo_count_last_hours,
  schema: {
    input: Joi.object({
      hours: Joi.number().min(1).max(24).required()
    }),
    // Validates `ctx.body.data` (not the `{ ok, data }` envelope)
    output: Joi.object({
      count: Joi.number().required()
    })
  }
}
```

## CRUD Routes (`src/server/miolo/routes/crud.mjs`)

For generic table CRUD endpoints (`/read`, `/find`, `/distinct`, `/key_list`, `/save`, `/update`, `/delete`), **always** configure:
1. `auth: { require: true, action: "error", error_code: 401 }`
2. `useUserFields` (`created_by` set on `/save`, `last_update_by` set on `/update`, `created_by` automatically stripped on `/update`)
3. A `before` hook enforcing row-level ownership (or `writableFields` / `readonlyFields` to block mass assignment):

```javascript
async function checkTodoOwnership(ctx) {
  const uid = ctx?.session?.user?.id
  if (!uid) return false

  if (ctx.method === "GET") {
    const parsed = new URL(ctx.request.url, "http://miolo.local")
    if (ctx.path.endsWith("/find")) {
      const id = Number(parsed.searchParams.get("id"))
      if (!Number.isInteger(id) || id <= 0) return false
      const conn = await ctx.miolo.db.get_connection()
      const row = await conn.selectOne("SELECT created_by FROM todo WHERE id = $1", [id], {})
      return row?.created_by === uid
    }
    parsed.searchParams.set("created_by", String(uid))
    ctx.request.url = `${parsed.pathname}${parsed.search}`
    return true
  }

  if (ctx.path.endsWith("/update") || ctx.path.endsWith("/delete")) {
    const id = Number(ctx.request.body?.id)
    if (!Number.isInteger(id) || id <= 0) return false
    const conn = await ctx.miolo.db.get_connection()
    const row = await conn.selectOne("SELECT created_by FROM todo WHERE id = $1", [id], {})
    return row?.created_by === uid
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
        writableFields: ["description", "done"],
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
```

**Built-in CRUD protections:**
- `/distinct` validates `distinct_field` strictly against `model.fields` (`400` on invalid column).
- `/update` and `/delete` require a valid scalar `id` and verify the table has an `id` column (`400` otherwise).
- `/update` strips `created_by` automatically when `useUserFields.use === true`.
- Never expose sensitive tables (like `account`) via generic CRUD routes.
