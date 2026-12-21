---
name: miolo-app-arch
description: Standard architecture patterns for miolo applications. Use when creating, modifying, or reviewing miolo applications to ensure proper project structure, directory organization, and file placement following miolo conventions established in miolo-sample.
---

# Miolo Application Architecture

This skill defines the standard architecture for miolo applications, based on modern best practices (as seen in `miolo-sample`).

## Project Structure Overview

```
miolo-app/
├── package.json          # npm scripts and dependencies
├── .env                  # Development environment variables
├── .editorconfig         # Editor configuration
├── .gitignore            # Git ignore rules
├── components.json       # shadcn/ui configuration
├── jsconfig.json         # JavaScript/Import path configuration
├── biome.json            # Biome configuration
├── postcss.config.js     # PostCSS/Tailwind configuration
├── docker/               # Hardened Docker deployment configuration
├── db/                   # Database initialization scripts and SQL files
├── build/                # Production build output (cli/ and server/)
├── src/                  # Source code
│   ├── cli/              # Client-side React application
│   ├── ns/               # Shared code (namespace: models, constants)
│   ├── server/           # Backend server code
│   └── static/           # Static assets
```

## Root Files

### package.json Scripts

Standard npm scripts for miolo development and deployment:

```json
{
  "scripts": {
    "reset": "rm -fr node_modules package-lock.json && npm i",
    "lint": "biome check ./src --reporter=github",
    "lint:fix": "biome check --write ./src --reporter=github",
    "lint:types": "tsc -p jsconfig.json --noEmit",
    "dev": "npx miolo dev",
    "deb": "npx miolo deb",
    "create-bin": "npx miolo create-bin",
    "build": "rm -fr build/cli/* build/server/* && npx miolo build-cli",
    "build-cli": "rm -fr build/cli/* build/server/* && npx miolo build-cli",
    "build-server": "npx miolo build-server && npm run create-bin",
    "start": "npx miolo start",
    "stop": "npx miolo stop",
    "restart": "npx miolo restart"
  }
}
```

### Import Aliases

Configure path aliases in `package.json`:

```json
{
  "imports": {
    "#cli/*": "./src/cli/*",
    "#ns/*": "./src/ns/*",
    "#server/*": "./src/server/*",
    "#static/*": "./src/static/*"
  }
}
```

Use these aliases consistently in imports: `import { db_todo_read } from "#server/io/db/todos/read.mjs"`.

### Environment Files

- `.env` — Local configuration loaded by `@dotenvx/dotenvx` **without** overriding real OS/Docker environment variables (`process.env > project .env > build .env > miolo defaults`).
- Production requires:
  - `MIOLO_SESSION_SECRET` (strong random secret, ≥ 32 chars; miolo refuses to start in `NODE_ENV=production` with missing/placeholder secrets).
  - `MIOLO_SESSION_SECURE=true` (also defaults to `true` in production when unset).
  - `MIOLO_HTTP_PROXY=true` (behind NGINX/HTTPS proxy; set `MIOLO_HTTP_PROXY_HOPS` if behind >1 proxy).
  - `MIOLO_HTTP_CORS=false` (recommended default for same-origin apps).
  - `MIOLO_REDIS_PASSWORD` & `MIOLO_DB_PASSWORD` (required by `docker/docker-compose.yaml`).

## Built-in Helpers Exported by `miolo`

Do **not** duplicate these utilities per app — import them directly from `"miolo"`:

- `miolo_crypt` — Password hashing (`scrypt` with per-user salt), verification, token generation, SHA-256, unbiased random passwords.
- `miolo_db_make_filter` & `miolo_escape_ilike` — Allowlist-enforced parameterized SQL `WHERE` clause builder.
- `miolo_schemas` — Reusable Joi field presets (`req_int`, `opt_int`, `req_str`, `opt_str_null`, `bool_null`, etc.).
- `with_miolo_input_schema` & `with_miolo_output_schema` — Joi validation wrappers for DB/route functions.

## Directory Structure

### docker/

Hardened Docker deployment configuration:
- `Dockerfile` — Minimal `node:24-alpine` image running as non-root `USER node`.
- `docker-compose.yaml` — `postgres:17-alpine`, `redis:7-alpine` with `--requirepass`, scoped mounts (`src:ro`, `.env:ro`, `package.json:ro`, named `miolo_node_modules`), `cap_drop: [ALL]`, `no-new-privileges:true`, and healthchecks.
- `start.sh`, `stop.sh`, `restart.sh`, `reset.sh`, `log.sh` — Pass `--env-file ../.env` to `docker compose`.

### db/

Database initialization scripts:
- `init.sh` — Database creation and setup script.
- `sql/` — SQL migration files executed in alphabetical order.

### build/

Production build output (generated, not versioned):
- `cli/` — Client assets served statically at `/build/cli`.
- `server/` — Server bundles (**NEVER** mount `build/` as static — only `"/build/cli": root("build/cli")`!).

### src/cli/

Client-side React application using `react-router` and React Contexts:

```
src/cli/
├── App.jsx              # Root application component (Theme, UI, Session providers)
├── entry-cli.jsx        # Client hydration entry point
├── index.html           # HTML template
├── components/          # Reusable UI components (shadcn/ui in ui/)
├── config/              # Client configuration
├── context/             # React contexts (data, session, theme, ui)
├── hooks/               # Custom React hooks
├── layout/              # Layout components (sidebar, nav, etc.)
├── lib/                 # Client utilities
└── pages/               # Page components
    ├── Index.jsx        # Auth split (IndexOffline vs DataProvider + IndexOnline)
    ├── IndexOnline.jsx  # Authenticated routes
    ├── IndexOffline.jsx # Unauthenticated routes (login, reset password, etc.)
    ├── dash/            # Dashboard pages
    ├── offline/         # Unauthenticated pages
    ├── security/        # Profile & password management
    └── [feature]/       # Feature-specific page directories
```

**Rules:**
- Mount `DataProvider` inside `Index.jsx` **only when `authenticated` is true** so unauthenticated visits do not fire `401` API requests.
- Use `useSessionContext()` / `fetcher` / `useSsrData()` instead of raw `fetch()`.

### src/ns/

Shared code accessible from both client and server:

```
src/ns/
└── models/              # Data models extending MioloModel / MioloArray
```

### src/server/

Backend server code:

```
src/server/
├── server.mjs           # Server entry point
├── bot/                 # Scripts to run from cron or console
├── io/                  # Data I/O layer
│   ├── cache/           # Cache layer between DB and routes (naming: ch_)
│   └── db/              # Database operations only. Uses Joi schemas. (naming: db_)
│       ├── triggers/    # Calustra table triggers (e.g. password hashing)
│       ├── users/       # User-related queries
│       └── [feature]/   # Feature-specific query directories
├── miolo/               # Miolo server configuration
│   ├── auth/            # Authentication strategies (passport, basic, guest)
│   ├── cache/           # Cache namespaces & config
│   ├── cron/            # Scheduled cron jobs
│   ├── routes/          # CRUD & queries route wiring
│   ├── ssr/             # SSR entry-server.jsx and loader.mjs
│   ├── db.mjs           # Database connection & triggers config
│   ├── http.mjs         # Static folders (ONLY /build/cli, /static, /), CORS, CSRF, rate limits
│   ├── index.mjs        # Main miolo config
│   └── socket.mjs       # Socket.IO config (userRooms, namespaces, ssr)
├── routes/              # Centralized GET/POST API endpoints (naming: r_)
│   ├── index.mjs        # Route registration array
│   ├── users/           # User endpoints
│   └── [feature]/       # Feature-specific route directories
├── trigger/             # Outgoing side effects: emails, push notifications, webhooks
└── utils/               # App-specific server utilities
```

**Rules:**
- **`io/db/`**: Strictly database operations; wrap with Joi schemas (`with_miolo_input_schema`); prefix `db_`; scope queries by `ctx.session.user.id`.
- **`io/cache/`**: Caching layer between DB and routes; prefix `ch_`; scope cache keys by user (`todos:user:${uid}`) and invalidate with `ctx.miolo.ssr.invalidate`.
- **`routes/`**: HTTP handlers only; prefix `r_`; validate inputs/outputs with Joi and return `{ ok, data }` or `{ ok, error }`.
- **`miolo/http.mjs`**: Only expose `"/build/cli": root("build/cli")`, `"/static": root("src/static")`, and `"/": root("src/static/public")`. Never expose `build/` or server files.
- **`miolo/ssr/loader.mjs`**: Always guard with `if (ctx?.session?.authenticated !== true) return {}` before loading private user data.

### src/static/

Static assets: `fonts/`, `img/`, `public/` (favicon, robots.txt), `style/` (global CSS).

## Development Workflow

1. **Create app**: `npx miolo create <app-name>`
2. **Develop**: `npm run dev` (hot reload on `MIOLO_PORT`)
3. **Build**: `npm run build` (client + SSR bundle) and `npm run build-server` (server bundle)
4. **Deploy**: Hardened `docker/` scripts or `build/server/run.mjs`

## Related Skills

- `miolo-security` — Full security checklist and hardening rules for Miolo apps
- `miolo-auth` — Passport (local + Google OAuth2), Basic, Guest, and `miolo_crypt`
- `miolo-routing` — API & CRUD route patterns
- `miolo-database` — PostgreSQL queries & `miolo_db_make_filter`
- `miolo-schemas` — Joi validation & `miolo_schemas`
- `miolo-ssr` & `miolo-caching` — SSR preloading, `useSsrData`, and WebSocket invalidation
