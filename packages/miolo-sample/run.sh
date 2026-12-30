#!/usr/bin/env bash
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_NAME="miolo-sample"
LOG_FILE="${MIOLO_LOG_FILE:-/var/log/afialapis/${APP_NAME}.log}"

usage() {
  cat <<EOF
Usage: ./run.sh <action> [target] [env] [container_name]

Actions:
  dev       Run development server (npx miolo dev)
  deb       Run development server with Node inspector (npx miolo deb)
  build     Build client + SSR bundles (npx miolo build)
  lint      Run Biome linter (npx biome check ./src)
  lint:fix  Run Biome linter with --write
  start     Start server (prod: npx miolo start, dev: npx miolo dev)
  stop      Stop server (and container when target=docker)
  restart   Restart server
  reset     Reinstall deps (local) or rebuild container, install deps and start (docker)
  db-init   Initialize database from db/sql/*.sql (local: db/init.sh, docker: psql)
  logs|log  Follow application logs

Targets:
  docker    Run inside Docker Compose (default for all actions)
  local     Run directly on the host

Environments:
  dev       Development mode (default for: dev, deb, build, lint, lint:fix, db-init)
  prod      Production mode (default for: start, stop, restart, reset, logs)

Examples:
  ./run.sh dev
  ./run.sh build
  ./run.sh lint:fix
  ./run.sh start
  ./run.sh stop
  ./run.sh reset
  ./run.sh dev local
  ./run.sh start local prod
EOF
}

ACTION="${1:-}"
if [ -z "$ACTION" ] || [ "$ACTION" = "-h" ] || [ "$ACTION" = "--help" ]; then
  usage
  exit 0
fi

# Default target (always docker) & env based on action
DEFAULT_TARGET="docker"
case "$ACTION" in
  dev|deb|build|lint|lint:fix|db-init)
    DEFAULT_ENV="dev"
    ;;
  start|stop|restart|reset|logs|log)
    DEFAULT_ENV="prod"
    ;;
  *)
    echo "[$APP_NAME] Unknown action: $ACTION" >&2
    usage >&2
    exit 1
    ;;
esac

TARGET="${2:-$DEFAULT_TARGET}"
ENV_MODE="${3:-$DEFAULT_ENV}"
CONTAINER_NAME="${4:-$APP_NAME}"

case "$TARGET" in
  local|docker) ;;
  *)
    echo "[$APP_NAME] Invalid target: $TARGET (expected: local | docker)" >&2
    exit 1
    ;;
esac

case "$ENV_MODE" in
  dev|prod) ;;
  *)
    echo "[$APP_NAME] Invalid env: $ENV_MODE (expected: dev | prod)" >&2
    exit 1
    ;;
esac

# Normalize log alias
if [ "$ACTION" = "log" ]; then
  ACTION="logs"
fi

# If action is start + dev, treat as dev
if [ "$ACTION" = "start" ] && [ "$ENV_MODE" = "dev" ]; then
  ACTION="dev"
fi

cd "$PROJECT_DIR"

# ---------------------------------------------------------------------------
# Local helpers
# ---------------------------------------------------------------------------
run_local_logged() {
  local cmd="$1"
  if [ -w "$LOG_FILE" ] || { [ ! -e "$LOG_FILE" ] && [ -w "$(dirname "$LOG_FILE")" ]; }; then
    NODE_ENV=production npx miolo "$cmd" 1>> "$LOG_FILE" 2>&1
  else
    NODE_ENV=production npx miolo "$cmd"
  fi
}

run_local() {
  case "$ACTION" in
    dev)
      NODE_ENV=development exec npx miolo dev
      ;;
    deb)
      NODE_ENV=development exec npx miolo deb
      ;;
    build)
      npx miolo build
      ;;
    lint)
      npx biome check ./src --reporter=github
      ;;
    lint:fix)
      npx biome check --write ./src --reporter=github
      ;;
    start)
      run_local_logged start
      ;;
    stop)
      run_local_logged stop
      ;;
    restart)
      run_local_logged restart
      ;;
    reset)
      rm -fr node_modules package-lock.json npm-lock.yaml
      npm i
      ;;
    db-init)
      local db_name
      db_name="$(read_env_var MIOLO_DB_DATABASE)"
      db_name="${db_name:-$APP_NAME}"
      if [ ! -f "$PROJECT_DIR/db/init.sh" ]; then
        echo "[$APP_NAME] Missing $PROJECT_DIR/db/init.sh" >&2
        exit 1
      fi
      bash "$PROJECT_DIR/db/init.sh" "$db_name"
      ;;
    logs)
      tail -f "$LOG_FILE"
      ;;
  esac
}

# ---------------------------------------------------------------------------
# Docker helpers
# ---------------------------------------------------------------------------
DOCKER_NETWORK="${MIOLO_DOCKER_NETWORK:-afialapis-app-network}"
DEFAULT_DEV_REDIS_PASSWORD="miolo-dev-redis-pass"
DEFAULT_DEV_DB_PASSWORD="postgres"

IS_MONOREPO="false"
COMPOSE_FILES=(-f "$PROJECT_DIR/docker-compose.yaml")
if [ "$ACTION" != "stop" ] && [ "$ACTION" != "logs" ]; then
  if [ "$ENV_MODE" = "dev" ] && [ -f "$PROJECT_DIR/docker-compose.dev.yaml" ]; then
    COMPOSE_FILES+=(-f "$PROJECT_DIR/docker-compose.dev.yaml")
  elif [ "$ENV_MODE" = "prod" ] && [ -f "$PROJECT_DIR/docker-compose.prod.yaml" ]; then
    COMPOSE_FILES+=(-f "$PROJECT_DIR/docker-compose.prod.yaml")
  fi
fi
if [ -f "$PROJECT_DIR/docker-compose.monorepo.yaml" ]; then
  IS_MONOREPO="true"
  COMPOSE_FILES+=(-f "$PROJECT_DIR/docker-compose.monorepo.yaml")
fi

# Read an env var from current environment or uncommented entry in .env
read_env_var() {
  local key="$1"
  local val="${!key:-}"
  if [ -n "$val" ]; then
    printf '%s' "$val"
    return 0
  fi
  if [ -f "$PROJECT_DIR/.env" ]; then
    local line
    line="$(grep -E "^[[:space:]]*${key}=" "$PROJECT_DIR/.env" | tail -n 1 || true)"
    if [ -n "$line" ]; then
      val="${line#*=}"
      # Strip inline comment (only outside quotes) and surrounding whitespace/quotes
      val="$(printf '%s' "$val" | sed -E 's/[[:space:]]+#.*$//; s/^[[:space:]]+//; s/[[:space:]]+$//; s/^"(.*)"$/\1/; s/^\x27(.*)\x27$/\1/')"
      printf '%s' "$val"
      return 0
    fi
  fi
  return 0
}

docker_preflight() {
  local errors=()

  # 1. Docker CLI & daemon
  if ! command -v docker >/dev/null 2>&1; then
    errors+=("Docker CLI ('docker') is not installed or not in PATH.")
  else
    if ! docker compose version >/dev/null 2>&1; then
      errors+=("Docker Compose v2 ('docker compose') is not available.")
    fi
    if ! docker info >/dev/null 2>&1; then
      errors+=("Docker daemon is not running or current user lacks permissions to access it.")
    fi
  fi

  # 2. .env file
  if [ ! -f "$PROJECT_DIR/.env" ]; then
    errors+=("Missing .env file at $PROJECT_DIR/.env")
  fi

  # Abort early if Docker or .env itself is missing
  if [ "${#errors[@]}" -gt 0 ]; then
    echo "[$CONTAINER_NAME][preflight] Cannot run Docker action '$ACTION':" >&2
    for err in "${errors[@]}"; do
      echo "  - $err" >&2
    done
    exit 1
  fi

  # 3. Required env vars (dev: fallback defaults; prod: fail fast; stop/logs: parse-safe fallback)
  local redis_pwd db_pwd session_secret
  redis_pwd="$(read_env_var MIOLO_REDIS_PASSWORD)"
  db_pwd="$(read_env_var MIOLO_DB_PASSWORD)"
  session_secret="$(read_env_var MIOLO_SESSION_SECRET)"

  if [ -z "$redis_pwd" ]; then
    if [ "$ENV_MODE" = "dev" ] || [ "$ACTION" = "stop" ] || [ "$ACTION" = "logs" ]; then
      export MIOLO_REDIS_PASSWORD="$DEFAULT_DEV_REDIS_PASSWORD"
      if [ "$ENV_MODE" = "dev" ]; then
        echo "[$CONTAINER_NAME][preflight] MIOLO_REDIS_PASSWORD not set -> using default dev password"
      fi
    else
      errors+=("MIOLO_REDIS_PASSWORD is not set in .env (generate with: openssl rand -hex 32)")
    fi
  fi

  if [ -z "$db_pwd" ]; then
    if [ "$ENV_MODE" = "dev" ] || [ "$ACTION" = "stop" ] || [ "$ACTION" = "logs" ]; then
      export MIOLO_DB_PASSWORD="$DEFAULT_DEV_DB_PASSWORD"
      if [ "$ENV_MODE" = "dev" ]; then
        echo "[$CONTAINER_NAME][preflight] MIOLO_DB_PASSWORD not set -> using default dev password"
      fi
    else
      errors+=("MIOLO_DB_PASSWORD is not set in .env (generate with: openssl rand -hex 24)")
    fi
  fi

  if [ "$ENV_MODE" = "prod" ] && [ "$ACTION" != "stop" ] && [ "$ACTION" != "logs" ]; then
    if [ -z "$session_secret" ] || [ "$session_secret" = "00000000-0000-0000-0000-000000000000" ] || [ "${#session_secret}" -lt 32 ]; then
      errors+=("MIOLO_SESSION_SECRET is missing or insecure in .env (generate with: openssl rand -hex 32)")
    fi
  fi

  if [ "${#errors[@]}" -gt 0 ]; then
    echo "[$CONTAINER_NAME][preflight] Missing required configuration for '$ACTION' ($ENV_MODE):" >&2
    for err in "${errors[@]}"; do
      echo "  - $err" >&2
    done
    exit 1
  fi

  # 4. External Docker network (only needed in prod for NGINX reverse proxy) & build dir
  if [ "$ACTION" != "stop" ] && [ "$ACTION" != "logs" ]; then
    if [ "$ENV_MODE" = "prod" ] && ! docker network inspect "$DOCKER_NETWORK" >/dev/null 2>&1; then
      echo "[$CONTAINER_NAME][preflight] Docker network '$DOCKER_NETWORK' not found. Creating it..."
      if ! docker network create "$DOCKER_NETWORK" >/dev/null; then
        echo "[$CONTAINER_NAME][preflight] Failed to create Docker network '$DOCKER_NETWORK'." >&2
        exit 1
      fi
    fi

    # Ensure build/ exists with current user ownership before Docker mounts it
    mkdir -p "$PROJECT_DIR/build"
  fi
}

dc() {
  docker compose -p "$APP_NAME" --env-file "$PROJECT_DIR/.env" "${COMPOSE_FILES[@]}" "$@"
}

is_container_up() {
  docker ps --filter "name=^/${CONTAINER_NAME}$" --format '{{.Status}}' | grep -q 'Up'
}

wait_for_container() {
  echo "[$CONTAINER_NAME] Waiting for container to be ready..."
  while ! is_container_up; do
    sleep 1
  done
}

ensure_container_up() {
  echo "[$CONTAINER_NAME] Ensuring container is up ($ENV_MODE)..."
  dc up -d "$CONTAINER_NAME"
  wait_for_container
}

docker_npm_install() {
  if [ "$IS_MONOREPO" = "true" ]; then
    # --install-links packs/copies file:../miolo* deps so npm also installs their transitive deps
    dc exec -T "$CONTAINER_NAME" sh -c "rm -f package-lock.json && npm i --install-links"
  else
    dc exec -T "$CONTAINER_NAME" npm i
  fi
}

docker_npm_install_run() {
  if [ "$IS_MONOREPO" = "true" ]; then
    dc run --rm --no-deps "$CONTAINER_NAME" sh -c "rm -f package-lock.json && npm i --install-links"
  else
    dc run --rm --no-deps "$CONTAINER_NAME" npm i
  fi
}

ensure_docker_deps_prod() {
  if ! dc run --rm --no-deps "$CONTAINER_NAME" sh -c 'test -x node_modules/.bin/miolo && test -f node_modules/.package-lock.json' >/dev/null 2>&1; then
    echo "[$CONTAINER_NAME] Installing production dependencies..."
    docker_npm_install_run
  fi
}

ensure_docker_deps() {
  local needs_install="false"
  if ! dc exec -T "$CONTAINER_NAME" test -x node_modules/.bin/miolo 2>/dev/null \
    || ! dc exec -T "$CONTAINER_NAME" test -f node_modules/.package-lock.json 2>/dev/null; then
    needs_install="true"
  elif [ "$ENV_MODE" = "dev" ] \
    && ! dc exec -T "$CONTAINER_NAME" test -x node_modules/.bin/biome 2>/dev/null; then
    # Previous prod install omitted devDependencies; reinstall under NODE_ENV=development
    needs_install="true"
  elif [ "$IS_MONOREPO" = "true" ] && dc exec -T "$CONTAINER_NAME" test -L node_modules/miolo 2>/dev/null; then
    # Replace stale file: symlink left from a non---install-links install
    needs_install="true"
  fi

  if [ "$needs_install" = "true" ]; then
    echo "[$CONTAINER_NAME] Installing dependencies inside container..."
    docker_npm_install
  fi
}

ensure_postgres_up() {
  local db_user
  db_user="$(read_env_var MIOLO_DB_USER)"
  db_user="${db_user:-postgres}"
  echo "[$CONTAINER_NAME][db] Ensuring postgres container is up and ready..."
  dc up -d postgres
  while ! dc exec -T postgres pg_isready -U "$db_user" >/dev/null 2>&1; do
    sleep 1
  done
}

docker_init_db() {
  local force_run="${1:-false}"
  local sql_dir="$PROJECT_DIR/db/sql"

  if [ ! -d "$sql_dir" ]; then
    return 0
  fi

  local sql_files=()
  while IFS= read -r f; do
    sql_files+=("$f")
  done < <(find "$sql_dir" -maxdepth 1 -name "*.sql" -type f | LC_ALL=C sort)

  if [ "${#sql_files[@]}" -eq 0 ]; then
    return 0
  fi

  local db_user db_name db_exists table_count
  db_user="$(read_env_var MIOLO_DB_USER)"
  db_user="${db_user:-postgres}"
  db_name="$(read_env_var MIOLO_DB_DATABASE)"
  db_name="${db_name:-$APP_NAME}"

  db_exists="$(dc exec -T postgres psql -U "$db_user" -d postgres -v db_name="$db_name" -tA <<< "SELECT 1 FROM pg_database WHERE datname = :'db_name';" | tr -d '[:space:]')"
  if [ "$db_exists" != "1" ]; then
    echo "[$CONTAINER_NAME][db] Creating database '$db_name'..."
    dc exec -T postgres createdb -U "$db_user" "$db_name"
  fi

  if [ "$force_run" != "true" ]; then
    table_count="$(dc exec -T postgres psql -U "$db_user" -d "$db_name" -tAc "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public';" | tr -d '[:space:]')"
    if [ -n "$table_count" ] && [ "$table_count" != "0" ]; then
      return 0
    fi
  fi

  echo "[$CONTAINER_NAME][db] Initializing database '$db_name' from db/sql/*.sql..."
  local sql_file
  for sql_file in "${sql_files[@]}"; do
    echo "[$CONTAINER_NAME][db]   -> $(basename "$sql_file")"
    dc exec -T postgres psql -v ON_ERROR_STOP=1 -U "$db_user" -d "$db_name" < "$sql_file"
  done
  echo "[$CONTAINER_NAME][db] Database '$db_name' ready."
}

ensure_docker_db() {
  docker_init_db "false"
}

docker_stop_app_and_container() {
  if is_container_up; then
    echo "[$CONTAINER_NAME] Stopping container..."
    dc stop "$CONTAINER_NAME"
  else
    echo "[$CONTAINER_NAME] Container is not running."
  fi
}

docker_exec_interactive() {
  if [ -t 0 ] && [ -t 1 ]; then
    dc exec -it -e NODE_ENV=development "$CONTAINER_NAME" "$@"
  else
    dc exec -T -e NODE_ENV=development "$CONTAINER_NAME" "$@"
  fi
}

run_docker() {
  docker_preflight

  case "$ACTION" in
    dev)
      ensure_container_up
      ensure_docker_db
      ensure_docker_deps
      echo "[$CONTAINER_NAME] Starting app in dev mode..."
      docker_exec_interactive npx miolo dev
      ;;
    deb)
      ensure_container_up
      ensure_docker_db
      ensure_docker_deps
      echo "[$CONTAINER_NAME] Starting app in debug mode..."
      docker_exec_interactive npx miolo deb
      ;;
    build)
      ensure_container_up
      ensure_docker_deps
      echo "[$CONTAINER_NAME] Building client + SSR inside container..."
      dc exec -T -e NODE_ENV=development "$CONTAINER_NAME" npx miolo build
      ;;
    lint)
      ensure_container_up
      ensure_docker_deps
      dc exec -T "$CONTAINER_NAME" npx biome check ./src --reporter=github
      ;;
    lint:fix)
      ensure_container_up
      ensure_docker_deps
      dc exec -T "$CONTAINER_NAME" npx biome check --write ./src --reporter=github
      ;;
    db-init)
      ensure_postgres_up
      docker_init_db "true"
      ;;
    start)
      ensure_docker_deps_prod
      echo "[$CONTAINER_NAME] Starting container and app in prod mode..."
      dc up -d "$CONTAINER_NAME"
      wait_for_container
      ;;
    stop)
      docker_stop_app_and_container
      ;;
    restart)
      if [ "$ENV_MODE" = "dev" ]; then
        docker_stop_app_and_container
        ensure_container_up
        ensure_docker_db
        ensure_docker_deps
        echo "[$CONTAINER_NAME] Starting app in dev mode..."
        docker_exec_interactive npx miolo dev
      else
        ensure_docker_deps_prod
        if is_container_up; then
          echo "[$CONTAINER_NAME] Restarting container in prod mode..."
          dc restart "$CONTAINER_NAME"
        else
          echo "[$CONTAINER_NAME] Starting container in prod mode..."
          dc up -d "$CONTAINER_NAME"
        fi
        wait_for_container
      fi
      ;;
    reset)
      if [ "$ENV_MODE" = "dev" ]; then
        if is_container_up; then
          docker_stop_app_and_container
        fi

        echo "[$CONTAINER_NAME] Rebuilding and recreating container (dev)..."
        dc up --build -d "$CONTAINER_NAME"
        dc up --force-recreate --no-deps -d "$CONTAINER_NAME"
        wait_for_container

        ensure_docker_db

        echo "[$CONTAINER_NAME] Installing dependencies..."
        docker_npm_install

        echo "[$CONTAINER_NAME] Starting app in dev mode..."
        docker_exec_interactive npx miolo dev
      else
        if [ "${MIOLO_SKIP_PULL:-false}" != "true" ]; then
          git pull
        fi

        if is_container_up; then
          docker_stop_app_and_container
        fi

        echo "[$CONTAINER_NAME] Rebuilding image and installing production dependencies..."
        dc build "$CONTAINER_NAME"
        docker_npm_install_run

        echo "[$CONTAINER_NAME] Starting services and app in prod mode..."
        dc up -d --wait postgres redis
        dc up -d --force-recreate --no-deps "$CONTAINER_NAME"
        wait_for_container
      fi
      ;;
    logs)
      if is_container_up && dc exec -T "$CONTAINER_NAME" test -s "/var/log/afialapis/${APP_NAME}.log" 2>/dev/null; then
        dc exec "$CONTAINER_NAME" tail -f "/var/log/afialapis/${APP_NAME}.log"
      else
        dc logs -f "$CONTAINER_NAME"
      fi
      ;;
  esac
}

if [ "$TARGET" = "local" ]; then
  run_local
else
  run_docker
fi
