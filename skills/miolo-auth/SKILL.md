---
name: miolo-auth
description: Authentication configuration and strategies for miolo applications. Use when implementing, modifying, or troubleshooting authentication, configuring auth strategies (passport, basic, guest), hashing passwords with miolo_crypt, or setting up user sessions.
---

# Miolo Authentication

Authentication configuration, password cryptography, and session strategies for miolo applications.

## Authentication Strategies

Miolo supports three built-in authentication strategies in `src/server/miolo/auth/`:

- `passport.mjs` — Recommended: Passport.js with **local (username/password)** and optional **Google OAuth2** + server-side Redis sessions.
- `basic.mjs` — HTTP Basic authentication (optional path-scoped prefixes).
- `guest.mjs` — Signed HS256 JWT guest tokens in HttpOnly cookies.

Configured in `src/server/miolo/index.mjs`:

```javascript
import passport from "./auth/passport.mjs"
// or: import basic from "./auth/basic.mjs"
// or: import guest from "./auth/guest.mjs"

export default {
  auth: {
    passport
  }
}
```

> **Note:** Export the strategy options directly (do **not** nest `{ basic: { ... } }` inside `auth/basic.mjs`).

---

## Passport Strategy (Recommended)

Miolo uses **async callbacks returning values or `[user, msg]` tuples** (not Passport's legacy `done(err, user)` callback style). Each app gets an isolated `KoaPassport` instance registered once at startup.

**File:** `src/server/miolo/auth/passport.mjs`

```javascript
import {
  db_auth_user,
  db_find_user_by_id,
  db_user_find_or_create_from_google
} from "#server/io/db/users/auth.mjs"

const get_user_id = async (user, _ctx) => user?.id

const find_user_by_id = async (id, ctx) => {
  return await db_find_user_by_id(ctx.miolo, id)
}

const local_auth_user = async (username, password, ctx) => {
  const [user, msg] = await db_auth_user(ctx.miolo, username, password)
  return [user, msg]
}

const google_auth_user = async (_accessToken, _refreshToken, profile, ctx) => {
  try {
    const google_id = profile.id
    const email = profile.emails?.[0]?.value
    const name = profile.displayName
    const google_picture = profile.photos?.[0]?.value

    return await db_user_find_or_create_from_google(
      ctx.miolo,
      email,
      name,
      google_id,
      google_picture
    )
  } catch (error) {
    ctx.miolo.logger.error(`[auth][google] Error preparing db user: ${error}`)
    return [undefined, "Authentication failed"]
  }
}

export default {
  get_user_id,
  find_user_by_id,
  local_auth_user,
  local_url_login: "/login",
  local_url_logout: "/logout",
  local_url_login_redirect: undefined,
  local_url_logout_redirect: "/",

  // Google OAuth2 routes are only registered when google_client_id is set
  google_auth_user,
  google_client_id: process.env.MIOLO_AUTH_GOOGLE_CLIENT_ID,
  google_client_secret: process.env.MIOLO_AUTH_GOOGLE_CLIENT_SECRET,
  google_url_login: "/auth/google",
  google_url_callback: process.env.MIOLO_AUTH_GOOGLE_CALLBACK_URL || "/auth/google/callback",
  google_url_logout: "/logout",
  google_url_logout_redirect: "/",

  // Optional lifecycle hooks
  after_login_callback: (ctx) => {
    ctx.miolo.logger.info(
      `[after login] User ${ctx.session?.user?.id} authenticated via ${ctx.session.auth_method}`
    )
  },
  after_session_cookie_callback: (ctx) => {
    ctx.miolo.logger.info(`[after session cookie] User ${ctx.session?.user?.id} resumed session`)
  },
  before_logout_callback: (ctx) => {
    ctx.miolo.logger.info(`[before logout] User ${ctx.session?.user?.id} logging out`)
  }
}
```

### Built-in Passport Security Guarantees

- **Session fixation protection:** `ctx.session` is wiped and its `externalKey` is rotated on every login (and `ctx.sessionId` is refreshed before `after_login_callback`).
- **Complete POST-only logout:** `POST /logout` (never `GET`) calls `await ctx.logout()`, sets `ctx.session = null`, destroys the session in Redis, expires cookies, and immediately disconnects any Socket.IO connections bound to that session.
- **No zombie sessions:** Failed logins do not persist empty sessions into Redis and never expose internal exceptions or stack traces to clients.
- **Google OAuth2 CSRF & Open Redirect protection:** Generates a single-use 32-byte random `state` nonce with a 10-minute TTL, verifies it with `timingSafeEqual`, and sanitizes all redirects to relative paths.
- **Brute-force rate limiting:** `POST /login` (case- and trailing-slash-normalized) is automatically protected by a stricter rate limit (`MIOLO_RATELIMIT_AUTH_MAX=20` per `15m`). Add extra sensitive POST endpoints (like `/api/user/forgot`) via `http.ratelimit.auth.paths`.
- **Multi-instance consistency:** When `cache.default.type` is `"combined"`, the session store automatically forces `"redis"` so logouts and revocations take effect immediately across all instances.

### Frontend Login & Logout

```jsx
import useSessionContext from "#cli/context/session/useSessionContext.mjs"

function AuthButtons() {
  const { localLogin, googleLogin, logout } = useSessionContext()

  const onSubmit = async (username, password) => {
    const res = await localLogin({ username, password })
    if (!res?.authenticated) {
      // show res.message || "Credenciales incorrectas"
    }
    // On success, MioloContextProvider updates state and connects Socket.IO automatically
  }

  return (
    <>
      <button onClick={() => googleLogin("/")}>Login with Google</button>
      <button onClick={logout}>Logout</button>
    </>
  )
}
```

> **IMPORTANT:** Google OAuth2 requires full browser navigation (`googleLogin(redirect)` sets `window.location.href`), never `fetch()`.

---

## Password Hashing with `miolo_crypt`

Never implement custom SHA-512 hashing or rely on a global `MIOLO_SESSION_SALT`. Use `miolo_crypt` exported from `"miolo"` (also available as `ctx.miolo.crypt`), which hashes with `crypto.scrypt` (`N=32768, r=8, p=1`, 16-byte random per-user salt) and verifies in constant time:

```javascript
import { miolo_crypt } from "miolo"

// Hash a new password (format: scrypt$32768$8$1$<saltHex>$<derivedHex>)
const hash = await miolo_crypt.hashPassword(plainPassword)

// Verify (supports transparent upgrade from legacy HMAC-SHA512 / scrypt-sha512)
const { valid, needsRehash } = await miolo_crypt.verifyPassword(plainPassword, storedHash)

// Generate single-use tokens (e.g. password reset) and store only their SHA-256 digest
const rawToken = miolo_crypt.generateToken(32)
const tokenHash = miolo_crypt.sha256(rawToken)

// Unbiased random password using crypto.randomInt
const tempPwd = miolo_crypt.generateRandomPassword(18)
```

### Database Trigger for Password Hashing

**File:** `src/server/io/db/triggers/user.mjs`

```javascript
import { miolo_crypt } from "miolo"

async function beforeInsertUser(_conn, params, options) {
  const raw_pwd = params?.password
  if (raw_pwd && !miolo_crypt.isScryptHash(raw_pwd) && !miolo_crypt.isWrappedLegacyHash(raw_pwd)) {
    params.password = await miolo_crypt.hashPassword(raw_pwd)
  }
  return [params, options, true]
}

export default {
  before_insert: beforeInsertUser
}
```

### User Authentication Queries

**File:** `src/server/io/db/users/auth.mjs`

```javascript
import { miolo_crypt } from "miolo"

export async function db_find_user_by_id(miolo, uid) {
  const conn = await miolo.db.get_connection()
  const query = `
    SELECT id, username, name, email, active, google_id, google_picture,
           last_login_date, last_login_ip, login_count, last_conn_at, created_at, last_update_at
      FROM account
     WHERE id = $1
       AND COALESCE(active, 1) = 1`
  const data = await conn.select(query, [uid], { transaction: undefined })
  return data[0]
}

export async function db_auth_user(miolo, username, password) {
  const conn = await miolo.db.get_connection()
  let data
  let msg = "Credenciales incorrectas" // Generic message prevents user enumeration

  const query = `
    SELECT id, password
      FROM account
     WHERE username = $1
       AND COALESCE(active, 1) = 1`
  const ruser = await conn.selectOne(query, [username], { transaction: undefined })

  if (ruser?.id !== undefined) {
    const { valid, needsRehash } = await miolo_crypt.verifyPassword(password, ruser.password)
    if (valid) {
      if (needsRehash) {
        const upgraded = await miolo_crypt.hashPassword(password)
        await conn.execute("UPDATE account SET password = $1 WHERE id = $2", [upgraded, ruser.id])
      }
      data = await db_find_user_by_id(miolo, ruser.id)
      msg = undefined
    }
  }

  return [data, msg]
}
```

> **Migrating legacy HMAC-SHA512 databases:** Run `node node_modules/miolo/src/engines/crypt/migrate_passwords.mjs --status` (supports `--wrap`, `--invalidate-legacy --confirm`, `--dry-run`, `--table=`, `--id-col=`, `--pwd-col=`).

---

## Basic Authentication

**File:** `src/server/miolo/auth/basic.mjs`

```javascript
import { db_auth_user } from "#server/io/db/users/auth.mjs"

const auth_user = async (username, password, ctx) => {
  const [user] = await db_auth_user(ctx.miolo, username, password)
  return user // Return truthy user object on success, or undefined/null/false on failure
}

export default {
  auth_user,
  realm: "My App",
  // Optional case-insensitive / trailing-slash-normalized path prefixes
  paths: ["/api", "/crud"]
}
```

---

## Guest Authentication

By default, Guest Auth signs and verifies native HS256 JWTs (`purpose: "miolo-guest"`, `admin: false`, domain-separated key derived from `session.secret`) stored in an `HttpOnly`, `SameSite=lax` cookie — **no custom token maker needed**:

**File:** `src/server/miolo/auth/guest.mjs`

```javascript
export default {}
```

If you provide a custom `make_guest_token(session)`, you **must** also provide `verify_guest_token(token, session)` (otherwise miolo fails closed and throws in production).

---

## Protecting Routes

Authentication is **required by default** (`require: true`) on CRUD and Query routes. For JSON APIs, always use `action: "error", error_code: 401` (not `action: "redirect"`):

```javascript
const auth = {
  require: true,
  action: "error",
  error_code: 401
}

export default [
  {
    prefix: "api",
    auth,
    routes: [
      // Explicitly opt out for public endpoints
      { method: "POST", url: "/user/forgot", auth: { require: false }, callback: r_forgot },
      // Protected by group auth (returns 401; MioloContextProvider auto-clears session on 401)
      { method: "GET", url: "/todo/list", callback: r_todo_list }
    ]
  }
]
```

## Session Environment Variables

```dotenv
# REQUIRED in production (>= 32 random chars; generate with: openssl rand -hex 32)
MIOLO_SESSION_SECRET=...
MIOLO_SESSION_KEY='my-app.sess'
MIOLO_SESSION_MAX_AGE=864000000
# Defaults to true in production when unset
MIOLO_SESSION_SECURE=true
MIOLO_SESSION_RENEW=true
MIOLO_SESSION_SAME_SITE=lax  # Required for Google OAuth2

# Only if using Google OAuth2 (omit/comment out if unused)
# MIOLO_AUTH_GOOGLE_CLIENT_ID=...
# MIOLO_AUTH_GOOGLE_CLIENT_SECRET=...
# MIOLO_AUTH_GOOGLE_CALLBACK_URL=/auth/google/callback
```
