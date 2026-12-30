---

name: miolo-app-arch
description: Standard architecture patterns for miolo applications. Use when creating, modifying, or reviewing miolo applications to ensure proper project structure, directory organization, and file placement following miolo conventions established in miolo-sample.
---

# Miolo Application Architecture

This skill defines the standard architecture for miolo applications, based on modern best practices (as seen in `miolo-sample`).

## Project Structure Overview

```
miolo-app/
├── package.json              # npm scripts (local & :docker) and dependencies
├── run.sh                    # Unified CLI runner (defaults to docker; supports local & docker)
├── Dockerfile                # Minimal node:24-alpine image running as USER node
├── docker-compose.yaml       # Portable base compose (app + isolated per-app redis & postgres)
├── docker-compose.dev.yaml   # Dev override (ports 8001/7001/9230, writable src/, db/sql auto-init)
├── docker-compose.prod.yaml  # Linux prod override (/var/ipsum, /var/lib/GeoIP, logs, NGINX network)
├── .env                      # Environment variables
├── .editorconfig             # Editor configuration
├── .gitignore                # Git ignore rules
├── components.json           # shadcn/ui configuration
├── jsconfig.json             # JavaScript/Import path configuration
├── biome.json                # Biome configuration
├── db/                       # Database initialization scripts and SQL files
├── build/                    # Production build output (cli/ and server/entry-server.js)
├── src/                      # Source code
│   ├── cli/                  # Client-side React application
│   ├── ns/                   # Shared code (namespace: models, constants)
│   ├── server/               # Backend server code
│   └── static/               # Static assets
```

## Root Files

### package.json Scripts & Dependencies

Every script in `package.json` delegates to `./run.sh` with an explicit target (`<cmd>` = `local`, `<cmd>:docker` = `docker`). Developers without local Node/npm can invoke `./run.sh <action>` directly (which always defaults to `docker`):

```json
{
  "scripts": {
    "reset": "./run.sh reset local",
    "reset:docker": "./run.sh reset docker prod",
    "reset:docker:dev": "./run.sh reset docker dev",
    "lint": "./run.sh lint local",
    "lint:docker": "./run.sh lint docker",
    "lint:fix": "./run.sh lint:fix local",
    "lint:fix:docker": "./run.sh lint:fix docker",
    "lint:types": "tsc -p jsconfig.json --noEmit",
    "dev": "./run.sh dev local",
    "dev:docker": "./run.sh dev docker",
    "deb": "./run.sh deb local",
    "deb:docker": "./run.sh deb docker",
    "build": "./run.sh build local",
    "build:docker": "./run.sh build docker",
    "start": "./run.sh start local prod",
    "start:docker": "./run.sh start docker prod",
    "stop": "./run.sh stop local",
    "stop:docker": "./run.sh stop docker",
    "restart": "./run.sh restart local prod",
    "restart:docker": "./run.sh restart docker prod",
    "logs": "./run.sh logs local",
    "logs:docker": "./run.sh logs docker",
    "db:init": "./run.sh db-init local",
    "db:init:docker": "./run.sh db-init docker"
  }
}
```

**Dependencies vs devDependencies:**

- `dependencies`: Only packages imported by server runtime (`src/server/` and `src/ns/`), e.g. `miolo`, `miolo-model`, `intre`, `joi`, `tinguir`.
- `devDependencies`: Client, SSR, CSS, and tooling packages (`react`, `react-dom`, `react-router`, `miolo-react`, `radix-ui`, `tailwindcss`, `@biomejs/biome`, etc.). `npx miolo build` bundles client and SSR (`noExternal: true`) into `build/`, so production `npm i` (`NODE_ENV=production`) stays lean and `npx miolo build` refuses to run under `NODE_ENV=production` (unless `--force` is passed).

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
  - `MIOLO_REDIS_PASSWORD` & `MIOLO_DB_PASSWORD` (enforced by `run.sh` preflight and `docker-compose.yaml` in `prod`; `run.sh` provides automatic defaults in `dev`).

## Built-in Helpers Exported by `miolo`

Do **not** duplicate these utilities per app — import them directly from `"miolo"`:

- `miolo_crypt` — Password hashing (`scrypt` with per-user salt), verification, token generation, SHA-256, unbiased random passwords.
- `miolo_db_make_filter` & `miolo_escape_ilike` — Allowlist-enforced parameterized SQL `WHERE` clause builder.
- `miolo_schemas` — Reusable Joi field presets (`req_int`, `opt_int`, `req_str`, `opt_str_null`, `bool_null`, etc.).
- `with_miolo_input_schema` & `with_miolo_output_schema` — Joi validation wrappers for DB/route functions.

## Directory Structure

### Docker & `run.sh` (project root)

Hardened, per-app isolated Docker setup in the project root:

- `Dockerfile` — Minimal `node:24-alpine` image running as non-root `USER node`.
- `docker-compose.yaml` — Portable base (Linux/macOS/Windows): per-app `<app>-postgres` (`postgres:17-alpine`) and `<app>-redis` (`redis:7-alpine` with `--requirepass`) on a private `internal: true` network with **no host ports**, scoped mounts (`src:ro`, `.env:ro`, `package.json:ro`, named `miolo_node_modules`), `cap_drop: [ALL]`, `no-new-privileges:true`, and healthchecks.
- `docker-compose.dev.yaml` — Dev override: publishes HTTP (`8001`), Vite HMR (`7001`), and debugger (`9230`), mounts `src/` writable (for `lint:fix`), mounts `biome.json`/`jsconfig.json`, and mounts `./db/sql:/docker-entrypoint-initdb.d:ro` on `postgres`.
- `docker-compose.prod.yaml` — Linux production server override: runs `npx miolo start` directly under `init: true` (so containers auto-restart after VPS/Docker reboots and stream logs to `docker compose logs`), mounts `/var/ipsum`, `/var/lib/GeoIP:ro`, `/var/log/afialapis`, `/etc/localtime:ro`, `/etc/timezone:ro`, and attaches the app container to external `afialapis-app-network` (for NGINX).
- `run.sh` — Unified runner (`./run.sh <action> [docker|local] [dev|prod] [container]`, defaulting to `docker`). Calls `npx miolo ...` / `npx biome ...` directly (never `npm run ...`), runs Docker preflight checks, auto-initializes empty dev databases from `db/sql/*.sql`, and installs container deps automatically.

### db/

Database initialization scripts:

- `init.sh` — Local PostgreSQL database creation and setup script (`npm run db:init`).
- `sql/` — SQL migration files executed in alphabetical order (also auto-loaded by Docker dev).

### build/

Production build output (generated via `npm run build` / `./run.sh build`, not versioned):

- `cli/` — Client assets (`index.html`, JS/CSS bundles) served statically at `/build/cli`.
- `server/` — Compiled SSR bundle (`entry-server.js`; **NEVER** mount `build/` as static — only `"/build/cli": root("build/cli")`!).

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
2. **Develop**: `npm run dev` (local) or `./run.sh dev` / `npm run dev:docker` (Docker-only, no local Node/Postgres/Redis required)
3. **Lint**: `npm run lint` / `npm run lint:fix` (or `./run.sh lint` / `./run.sh lint:fix` in Docker)
4. **Build**: `npm run build` (local) or `./run.sh build` (Docker) — builds client + SSR bundles into `build/` (refuses to run under `NODE_ENV=production`)
5. **Deploy (prod)**: `./run.sh start` / `./run.sh reset` (Docker production with `docker-compose.prod.yaml`) or `npm run start` (local)

## Related Skills

- `miolo-security` — Full security checklist and hardening rules for Miolo apps
- `miolo-auth` — Passport (local + Google OAuth2), Basic, Guest, and `miolo_crypt`
- `miolo-routing` — API & CRUD route patterns
- `miolo-database` — PostgreSQL queries & `miolo_db_make_filter`
- `miolo-schemas` — Joi validation & `miolo_schemas`
- `miolo-ssr` & `miolo-caching` — SSR preloading, `useSsrData`, and WebSocket invalidation
