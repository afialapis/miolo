---
name: miolo-caching
description: Advanced data caching and real-time synchronization patterns for miolo applications. Use when handling server-side Redis caching (io/cache), useSsrData() with IndexedDB caching, ctx.miolo.ssr.invalidate(), or real-time invalidation via Socket.IO.
---

# Miolo Caching & Sockets

Server-side caching (`ctx.miolo.cache`), client-side SSR/IndexedDB caching (`useSsrData`), and real-time WebSocket synchronization (`ctx.miolo.io` & `ctx.miolo.ssr.invalidate`).

## Server-Side Cache (`src/server/io/cache/`)

Always scope cached user data by `userId` (never use a global key like `"todos"` for private user data):

```javascript
// src/server/io/cache/todos.mjs
import { db_todo_read } from "#server/io/db/todos/read.mjs"
import { COMMON_CACHE_NS } from "#server/miolo/cache/ns.mjs"

const _user_todos_cache_key = (ctx) => {
  const uid = ctx?.session?.user?.id
  return uid !== undefined ? `todos:user:${uid}` : undefined
}

export async function ch_todo_read(ctx, { filter, options }) {
  const cacheKey = _user_todos_cache_key(ctx)
  if (!cacheKey) {
    return []
  }

  return await ctx.miolo.cache.item_get_or_set_json(COMMON_CACHE_NS, cacheKey, async () => {
    return await db_todo_read(ctx, { filter, options })
  })
}

export async function ch_todo_drop(ctx) {
  const cacheKey = _user_todos_cache_key(ctx)
  if (!cacheKey) return

  await ctx.miolo.cache.item_unset(COMMON_CACHE_NS, cacheKey)

  const uid = ctx?.session?.user?.id
  // Updates cache version and notifies only this user's sockets (works in HTTP & miolo_cron)
  await ctx.miolo.ssr.invalidate(ctx, "todos", {
    excludeCurrent: true,
    userIds: uid !== undefined ? [uid] : undefined
  })
}
```

### Cache Options & Helpers

- `ctx.miolo.cache.item_get_or_set_json(ns, key, loader, { version: false })` — Pass `{ version: false }` for internal non-SSR cache keys so they do not write `versions:*` entries.
- `ctx.miolo.cache.item_unset(ns, key, { version: false })` and `items_unset(ns, keys, opts)` — Remove single or multiple keys.
- `ctx.miolo.cache.get_cache_version(ns, key)` / `get_cache_versions(ns, keys)` — O(N) version lookups supporting composite keys with colons (e.g. `season_team:1:12`).
- **Multi-instance safety:** `cache.mother` (which holds `versions:*`) and `cache.session` automatically use `"redis"` when `cache.default.type === "combined"`, so `miolo_cron` and multiple server instances always share fresh versions and session revocations.

---

## Real-Time Invalidation with `ctx.miolo.ssr.invalidate()`

Prefer `ctx.miolo.ssr.invalidate(ctx, name, options)` over calling `io.emitSsrRefresh` directly: it updates the cache version **and** emits `ssr-refresh` if Socket.IO is attached (and degrades cleanly without throwing inside `miolo_cron` scripts where `io` is not available).

```javascript
// Notify other tabs/sessions of the same user (requires socket.userRooms: true)
await ctx.miolo.ssr.invalidate(ctx, "todos", {
  excludeCurrent: true,
  userIds: [ctx.session.user.id]
})

// Notify specific rooms with lazy refresh (avoids abrupt UI jumps)
await ctx.miolo.ssr.invalidate(ctx, "league:42", {
  excludeCurrent: true,
  lazy: true,
  rooms: ["ssr:league:42"]
})

// Push refresh only to the originating client
await ctx.miolo.ssr.invalidate(ctx, "personal_stats", {
  onlyCurrent: true,
  userIds: [ctx.session.user.id]
})
```

### Lazy Refresh (`lazy: true`)

When `lazy: true` is passed, `useSsrData` sets `pendingLazyRefreshRef` and defers the reload until a natural boundary (navigation or window focus), preventing abrupt scroll/layout jumps while the user is reading.

---

## Socket.IO Security & Configuration

**File:** `src/server/miolo/socket.mjs`

```javascript
import { COMMON_CACHE_NS } from "./cache/ns.mjs"

export default {
  enabled: true,
  // Joins each authenticated socket to room `user_<id>` for targeted invalidation
  userRooms: true,
  // requireAuth defaults to true when passport session store is configured
  // allowedOrigins defaults to same-origin (matching host + protocol)
  namespaces: [
    {
      name: "ping",
      // ctx is an isolated per-socket context with ctx.miolo, ctx.socket, ctx.mioloUser, ctx.mioloSession
      listener: async (ctx, data) => {
        ctx.miolo.logger.info(`[socket][ping] uid=${ctx.mioloUser} data=${JSON.stringify(data)}`)
      }
    }
  ],
  ssr: {
    enabled: true,
    namespace: COMMON_CACHE_NS
    // Optional per-key authorization hook for ssr-subscribe & ssr-versions:
    // canSubscribe: async (socket, key) => true
  }
}
```

**Built-in Socket.IO protections:**
- Verifies signed Koa session cookies during handshake; rejects unauthenticated connections when `requireAuth` is enabled.
- Validates `Origin` (both host and `http:`/`https:` scheme) against CSWSH.
- Automatically connects on `localLogin()` and disconnects on `POST /logout`, `destroyByKey()`, or session expiry.
- Rate-limits `ssr-subscribe`, `ssr-unsubscribe`, `ssr-versions`, and namespace events per socket.
- `miolo-cli` automatically sends `x-socket-id` on every `fetcher` request so `excludeCurrent` / `onlyCurrent` work seamlessly.

---

## Client-Side `useSsrData()` & IndexedDB Cache

```javascript
const { data: todos, setData, refresh, invalidate, ok, ready, error } = useSsrData("todos", {
  url: "/api/todo/list",
  params: { options: { limit: 20 } },
  model: TodoList,
  modifier: (list) => list.sort((a, b) => b.created_at - a.created_at),
  cache: true,        // Enable per-user IndexedDB caching
  ttl: 300,           // Optional TTL in seconds
  autoRefresh: true,  // Auto-refresh on socket ssr-refresh / version mismatch
  effect: true        // Defer loading & socket subscription until true
})
```

- **Per-user IndexedDB isolation:** Entries are stored under `ssr-cache-u<userId>-<name>` (or `ssr-cache-anon-<name>`), validated against `paramsKey`, and automatically wiped by `clearSsrCache()` on `logout()` and HTTP `401`.
- **Batched `ssr-versions`:** Multiple `useSsrData` hooks mounting on the same screen batch their version checks into a single socket `ssr-versions` emit.
