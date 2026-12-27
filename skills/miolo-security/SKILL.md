---
name: miolo-security
description: Security rules, checklists, and hardening patterns for miolo applications. Use when reviewing code, adding routes/queries/auth/SSR/Docker config, or preparing a miolo app for production to prevent common vulnerabilities (IDOR, mass assignment, SQLi, XSS, CSRF, session/cache leaks).
---

# Miolo Security Checklist & Patterns

Mandatory security practices for every application built with `miolo`.

## 1. Static File Serving (`src/server/miolo/http.mjs`)

- **ONLY** mount `"/build/cli": root("build/cli")`, `"/static": root("src/static")`, and `"/": root("src/static/public")`.
- **NEVER** mount `"/build": root("build")` or parent directories — doing so exposes server/SSR bundles (`build/server/entry-server.js`) publicly.

## 2. Authentication, Passwords & Sessions

- **Passwords:** Always use `miolo_crypt` from `"miolo"` (`hashPassword` / `verifyPassword` using per-user salted `scrypt`, `N=32768`). Never hash with plain SHA-512 or a global salt.
- **Active account check:** Always include `AND COALESCE(active, 1) = 1` in login and `find_user_by_id` queries.
- **No user enumeration:** Return a single generic message (`"Credenciales incorrectas"`) for both unknown users and wrong passwords.
- **Password reset (`/user/forgot`):** Generate a single-use random token (`miolo_crypt.generateToken(32)`), store only its SHA-256 hash (`miolo_crypt.sha256(token)`) with short TTL (e.g. 30 min), and verify on `/user/reset-password`. Never overwrite passwords immediately or email plaintext passwords.
- **Session secret:** Set a unique ≥ 32-char random `MIOLO_SESSION_SECRET` (`openssl rand -hex 32`) in production. Miolo refuses to start in `NODE_ENV=production` with missing, short, or placeholder secrets.
- **Logout:** Always use `POST /logout` (never `GET`). Miolo automatically destroys the Redis session, clears cookies, disconnects Socket.IO, and wipes IndexedDB SSR cache.

## 3. Authorization, IDOR & Mass Assignment

- **JSON APIs & CRUD auth:** Use `auth: { require: true, action: "error", error_code: 401 }` (never `action: "redirect"`). Only set `auth: { require: false }` on explicitly public endpoints.
- **Act on `ctx.session.user.id`, never client IDs:** For profile updates (`/user/save`) and password changes (`/user/chpwd`), always take the target user ID from `ctx.session.user.id`, never from `params.id` or `params.username`.
- **Strict Joi allowlist schemas:** Every mutation route/DB function must validate input with a strict Joi schema allowing only editable fields (never pass raw `params` straight to `Model.update` / `Model.insert`).
- **Row-level ownership:** Scope all `db_*` reads, updates, and deletes by `created_by = ctx.session.user.id` (unless a server-verified admin role applies). On CRUD routes, always configure `useUserFields`, `writableFields`, and a `before` ownership check; never expose `account` via generic CRUD.
- **Frontend permissions are UI-only:** Never rely on `permiss` in React for security — enforce every permission check on the backend.

## 4. SQL & Dynamic Query Filters

- **Use `miolo_db_make_filter` from `"miolo"`:** Always pass a non-empty `options.fields` allowlist.
- **Substring search:** Use `{ alias: "col", contains: true }` (escaped `ILIKE`) instead of regex `~*`.
- **Parameterize everything:** Including `LIMIT $N` (bounded in Joi, e.g. `.min(1).max(1000)`).
- **Required IDs:** Use `miolo_schemas.req_int` (never `opt_int`) for delete/update/toggle IDs.

## 5. SSR, Caching & Sockets

- **SSR loader guard:** Start `src/server/miolo/ssr/loader.mjs` with `if (ctx?.session?.authenticated !== true) return {}` before loading private data.
- **User-scoped server cache keys:** Include `userId` in cache keys (e.g. `todos:user:${uid}`), never share a global key for private user records.
- **Targeted WebSocket invalidation:** Enable `userRooms: true` in `socket.mjs` and pass `userIds: [uid]` to `ctx.miolo.ssr.invalidate(...)`. For multi-tenant rooms, implement `socket.ssr.canSubscribe(socket, key)`.

## 6. HTTP, Reverse Proxy & Production Deployment

- **Production `.env`:**
  - `NODE_ENV=production`
  - `MIOLO_HTTP_PROXY=true` (behind NGINX; set `MIOLO_HTTP_PROXY_HOPS` if behind multiple proxies)
  - `MIOLO_SESSION_SECURE=true`
  - `MIOLO_HTTP_CORS=false` (never enable `cors: { credentials: true }` without an explicit non-wildcard `origin`)
  - `MIOLO_MAILER_PORT=587` and `MIOLO_MAILER_TLS_REJECT_UNAUTHORIZED=true` (default)
  - `MIOLO_REDIS_PASSWORD` & `MIOLO_DB_PASSWORD` set to strong random values
- **Rate limits:** Miolo protects `POST /login` automatically; add extra unauthenticated POST routes (like `/api/user/forgot` and `/api/user/reset-password`) to `http.ratelimit.auth.paths`.
- **Docker:** Keep `Dockerfile`, `docker-compose.yaml`, `docker-compose.dev.yaml`, `docker-compose.prod.yaml`, and `run.sh` in the project root. Run containers as non-root `USER node`, isolate per-app `postgres:17-alpine` and `redis:7-alpine` (`--requirepass`) on a private `internal: true` network with no host ports, drop capabilities (`cap_drop: [ALL]`, `no-new-privileges:true`), pass `--env-file .env`, and in production mount only required paths (`src:ro`, `.env:ro`, `package.json:ro` — never mount `.git/` or `db/` in prod, and never run `miolo build` in production).
