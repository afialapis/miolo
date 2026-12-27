import { existsSync } from "node:fs"
import path from "node:path"
import { config } from "@dotenvx/dotenvx"
import { intre_locale_init } from "intre"
import { findClosestPackageJson, getInfoFromPkg } from "./util.mjs"

function _get_miolo_config_path(proyEnvPath, appName) {
  const mioloEnv =
    appName === "miolo-demo" || appName === "miolo-sample"
      ? "../miolo/src/config/.env"
      : "node_modules/miolo/src/config/.env"

  const mioloPath = path.join(proyEnvPath, mioloEnv)
  if (existsSync(mioloPath)) {
    return mioloPath
  }
  return null
}

function _get_miolo_config_path_on_build(proyEnvPath, srvDest) {
  const mioloPath = path.join(proyEnvPath, srvDest, ".env")
  if (existsSync(mioloPath)) {
    return mioloPath
  }
  return null
}

export function init_env_config() {
  intre_locale_init(process.env.MIOLO_INTRE_LOCALE)

  const proyEnvPath = findClosestPackageJson(process.cwd())
  const [appName, srvDest] = getInfoFromPkg(proyEnvPath)
  const debug = process.env.MIOLO_DOTENVX_DEBUG === "true" || process.env.DOTENVX_DEBUG === "true"

  // Load in highest-to-lowest precedence without override so real OS / Docker / K8s
  // environment variables are NEVER clobbered by on-disk .env files:
  //   process.env (OS/container) > project .env > build .env > miolo default .env

  // 1. Project root config
  if (proyEnvPath) {
    const rootEnvFile = path.join(proyEnvPath, ".env")
    if (existsSync(rootEnvFile)) {
      config({ path: rootEnvFile, debug })
    }
  }

  // 2. Project build folder defaults (if present)
  const buildEnvPath = _get_miolo_config_path_on_build(proyEnvPath, srvDest)
  if (buildEnvPath) {
    config({ path: buildEnvPath, debug })
  }

  // 3. Miolo fallback defaults
  const libEnvPath = _get_miolo_config_path(proyEnvPath, appName)
  if (libEnvPath) {
    config({ path: libEnvPath, debug })
  }
}
