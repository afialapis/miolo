---
name: miolo-ssr
description: Server-Side Rendering (SSR) patterns for miolo applications. Use when implementing data preloading on the server, configuring SSR loader securely, or using the useSsrData hook for client-side hydration, IndexedDB caching, and remote data loading.
---

# Miolo Server-Side Rendering (SSR)

Server-side data preloading, secure SSR context hydration, and client-side `useSsrData` patterns for miolo applications.

## Backend — SSR Loader (`src/server/miolo/ssr/loader.mjs`)

The SSR loader preloads data on the server before rendering the initial HTML.

> **CRITICAL SECURITY RULE:** Always check `ctx?.session?.authenticated === true` at the top of `loader(ctx)` before loading any private user data, and scope all queries to `ctx.session.user.id`. Otherwise, unauthenticated visitors receive private data embedded in `window.__CONTEXT.ssr_data`!

```javascript
import { ch_todo_read } from "#server/io/cache/todos.mjs"

export const loader = async (ctx) => {
  // Mandatory guard for private data
  if (ctx?.session?.authenticated !== true) {
    return {}
  }

  let todos = []
  try {
    todos = await ch_todo_read(ctx, { options: { limit: 4 } })
    todos = todos.sort((a, b) => b.created_at - a.created_at)
  } catch (_) {}

  // Keys must match the `name` passed to client `useSsrData(name, options)`
  return {
    lastTodos: todos
  }
}
```

### Built-in SSR Hardening in Miolo

- **XSS escaping:** `window.__CONTEXT` escapes `<`, `>`, `&`, `\u2028`, `\u2029` automatically in `html.mjs`.
- **Sensitive user fields stripped:** `password`, `pwd`, `salt`, `secret`, `totp`, `reset_token`, etc. are stripped from `ctx.session.user` before embedding in `window.__CONTEXT`.
- **Web Cache Deception protection:** SSR HTML responses set `Cache-Control: private, no-store, no-cache, must-revalidate` and `Vary: Cookie`, and only respond on `GET`/`HEAD` (returning `404` for unmatched `POST`/`PUT`/`DELETE`).
- **Production error hiding:** SSR errors return generic `"Internal Server Error"` in `NODE_ENV=production` and omit internal `hostname`/`port` from client config.

### URL-Based Conditional Loading

```javascript
export const loader = async (ctx) => {
  if (ctx?.session?.authenticated !== true) {
    return {}
  }

  const data = {}
  if (ctx.path.startsWith("/dashboard")) {
    try {
      data.stats = await db_dashboard_stats(ctx, { user_id: ctx.session.user.id })
    } catch (_) {}
  }
  return data
}
```

---

## Client-Side — `useSsrData(name, options)` Hook

`useSsrData` hydrates from `window.__CONTEXT.ssr_data[name]`, optionally caches in per-user IndexedDB, fetches via `url` or `loader` on miss/refresh, and subscribes to Socket.IO `ssr-refresh` / `ssr-versions` events.

### Hook Signature

```javascript
const {
  data,       // Parsed data (after `model` and `modifier`)
  setData,    // Directly update state (e.g. optimistic updates)
  refresh,    // () => Promise<void> — re-fetch remotely
  invalidate, // () => Promise<void> — clear IndexedDB entry for this key
  error,      // string | undefined
  ok,         // boolean
  ready       // boolean (true once SSR'd or remotely loaded)
} = useSsrData(name, {
  defval: [],         // Default value before load (default: [])
  url: "/api/...",    // Endpoint for fetcher.get(url, params) (provide `url` OR `loader`)
  loader: undefined,  // Custom async (context, fetcher, params) => data
  params: undefined,  // Request params (deep-serialized into stable paramsKey)
  model: undefined,   // Optional MioloModel / MioloArray constructor
  modifier: undefined,// Optional (data) => transformedData
  effect: undefined,  // Optional boolean or () => boolean; skips fetch & socket until true
  cache: false,       // Enable per-user IndexedDB cache (ssr-cache-u<id>-<name>)
  ttl: undefined,     // Cache TTL in seconds
  autoRefresh: true   // Auto-refresh on socket ssr-refresh / cache expiry
})
```

### Standard `DataProvider` Example

**File:** `src/cli/context/data/DataProvider.jsx`

```javascript
import { useCallback, useState } from "react"
import useSessionContext from "#cli/context/session/useSessionContext.mjs"
import TodoList from "#ns/models/TodoList.mjs"
import DataContext from "./DataContext.jsx"

const DataProvider = ({ children }) => {
  const [breads, setBreads] = useState([])
  const { useSsrData } = useSessionContext()

  const {
    data: lastTodos,
    refresh: refreshLastTodos,
    ready
  } = useSsrData("lastTodos", {
    url: "/api/todo/list",
    params: { options: { limit: 4 } },
    model: TodoList,
    modifier: (data) => data.sort((a, b) => b.created_at - a.created_at)
  })

  const setTitle = useCallback((title) => {
    if (typeof document !== "undefined") {
      document.title = title
    }
  }, [])

  return (
    <DataContext.Provider
      value={{
        lastTodos,
        refreshLastTodos,
        loading: !ready,
        loaded: ready,
        breads,
        setBreads,
        setTitle
      }}
    >
      {children}
    </DataContext.Provider>
  )
}

export default DataProvider
```

### Custom Remote Loader & Deferred Loading (`effect`)

```javascript
const { data: matches, refresh, ready } = useSsrData(`matches-${teamId}`, {
  url: "/api/league/match/read",
  params: { filter: { id_season_team: teamId } },
  effect: Boolean(teamId), // Skips socket subscribe, ssr-versions, and fetch until teamId is truthy
  cache: true,
  ttl: 300
})
```

### Important Rules

1. **Mount `DataProvider` only when authenticated** (inside `Index.jsx` after `if (!authenticated) return <IndexOffline />`).
2. **Match keys** between `src/server/miolo/ssr/loader.mjs` and `useSsrData(name, ...)`.
3. **Never use `window`/`document` unguarded** in SSR-rendered code (check `typeof document !== "undefined"`).
4. **Use `ctx.miolo.ssr.invalidate(ctx, name, { excludeCurrent: true, userIds: [uid] })`** on mutations to keep other tabs/clients in sync (see `miolo-caching` skill).
