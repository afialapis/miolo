---
name: miolo-session-context
description: Session and context management for miolo applications. Use when working with user authentication, session state, context properties in routes/middleware (backend), or useMioloContext/SessionProvider (client).
---

# Miolo Session & Context Management

Session and authentication context management across backend (`ctx`) and client (`useMioloContext` / `useSessionContext`).

## Backend (Server-Side Context)

### Request & Miolo Properties

```javascript
export async function r_example(ctx, params) {
  const body = ctx.request.body   // Parsed JSON/form body or GET query params
  const clientIp = ctx.request.ip // Spoofing-resistant client IP
  const logger = ctx.miolo.logger // Winston logger
  const crypt = ctx.miolo.crypt   // Password & token crypto helpers

  const uid = ctx.session?.user?.id
  const isAuth = ctx.session?.authenticated === true
  const authMethod = ctx.session?.auth_method // "local" | "google" | "basic" | "guest"

  return { ok: true, data: { uid, isAuth, authMethod } }
}
```

**Session properties:**
- `ctx.session.user` — Authenticated user object (sensitive keys like `password`/`salt`/`secret` are automatically stripped before SSR serialization).
- `ctx.session.authenticated` — Boolean authentication status.
- `ctx.session.auth_method` — `"local"`, `"google"`, `"basic"`, or `"guest"`.
- `ctx.session.token` — Guest JWT token (guest auth only).
- `ctx.miolo.session.destroyByKey(externalKey)` — Programmatically revoke a session in Redis and disconnect its active Socket.IO connections.

**Passport methods on `ctx`:**
- `ctx.isAuthenticated()` / `ctx.isUnauthenticated()`
- `await ctx.login(user)` — Used internally by Miolo's `/login` and OAuth callback handlers (rotates `externalKey` automatically).
- `await ctx.logout()` — Async; Miolo's `POST /logout` handler runs `await ctx.logout()`, sets `ctx.session = null`, clears cookies, and disconnects sockets.

> **Logging rule:** Never log raw `ctx.sessionId`, passwords, or tokens. Miolo's `redact_sensitive` and `mask_secret_id` helpers automatically redact secrets in framework logs.

---

## Client-Side (React Context)

### `useMioloContext()` Hook (`miolo-react`)

```javascript
import { useMioloContext } from "miolo-react"

function MyComponent() {
  const {
    user,          // User object (or undefined when unauthenticated)
    updateUser,    // (newUser) => void
    authenticated, // boolean
    fetcher,       // Fetcher instance (auto-attaches x-socket-id & handles 401)
    socket,        // Socket.IO client instance (auto-connects on login, disconnects on logout)
    logger,        // Client logger
    localLogin,    // async ({ username, password }) => { authenticated, user, message, config }
    googleLogin,   // (redirect = "/") => void (navigates to /auth/google)
    logout,        // async () => { user: undefined, authenticated: false }
    useSsrData,    // (name, options) => { data, setData, refresh, invalidate, error, ok, ready }
    authMethod     // "local" | "google" | ...
  } = useMioloContext()
}
```

### Automatic Lifecycle Behavior in `MioloContextProvider`

- **On `localLogin(credentials)`:** Posts to `/login`, updates `user`/`authenticated` in context, and connects `socket` immediately (no page reload needed).
- **On `logout()`:** Posts to `POST /logout`, disconnects `socket`, clears all `ssr-cache-*` IndexedDB entries via `clearSsrCache()`, and resets `authenticated: false`.
- **On HTTP `401` from any `fetcher` call:** `fetcher.set_on_unauthorized` triggers automatically — clears `ssr-cache-*` in IndexedDB, disconnects `socket`, and resets `authenticated: false` so `<Index />` renders `<IndexOffline />` (`<Login />`).

### `SessionProvider` Wrapper

**File:** `src/cli/context/session/SessionProvider.jsx`

```javascript
import { useMioloContext } from "miolo-react"
import { useEffect, useState } from "react"
import makePermissioner from "./makePermissioner.mjs"
import SessionContext from "./SessionContext.mjs"

const SessionProvider = ({ children }) => {
  const { user, ...props } = useMioloContext()
  const [permiss, setPermiss] = useState(makePermissioner(user))

  useEffect(() => {
    setPermiss(makePermissioner(user))
  }, [user])

  return (
    <SessionContext.Provider value={{ session: user, permiss, ...props }}>
      {children}
    </SessionContext.Provider>
  )
}

export default SessionProvider
```

> **Security reminder:** Frontend `permiss` is for **UI visibility only**. Always enforce authorization and row-level ownership in backend routes and `io/db/` queries.

### Client Login Flow Example

```javascript
import useSessionContext from "#cli/context/session/useSessionContext.mjs"

function LoginForm() {
  const { localLogin, googleLogin } = useSessionContext()

  const handleSubmit = async (username, password) => {
    const res = await localLogin({ username, password })
    if (!res?.authenticated) {
      // Display res?.message || "Credenciales incorrectas"
    }
  }
}
```

### Updating User Profile

```javascript
import useSessionContext from "#cli/context/session/useSessionContext.mjs"

function ProfileEditor() {
  const { session, fetcher, updateUser } = useSessionContext()

  const handleSave = async (name) => {
    const res = await fetcher.post("/api/user/save", { name })
    if (res.ok) {
      updateUser({ ...session, ...res.data })
    }
  }
}
```
