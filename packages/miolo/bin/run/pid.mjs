import {
  chmodSync,
  closeSync,
  constants as fsConstants,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeFileSync
} from "node:fs"
import os from "node:os"
import path from "node:path"

function _sanitizeAppName(appName) {
  const safe = String(appName || "miolo")
    .trim()
    .replace(/[^a-zA-Z0-9._-]/g, "_")
  if (!safe || safe === "." || safe === "..") {
    return "miolo"
  }
  return safe
}

function _ensurePrivatePidDir() {
  const uid = typeof process.getuid === "function" ? process.getuid() : undefined
  let dir
  if (process.env.MIOLO_PID_DIR) {
    dir = path.resolve(process.env.MIOLO_PID_DIR)
  } else if (process.env.XDG_RUNTIME_DIR) {
    dir = path.join(path.resolve(process.env.XDG_RUNTIME_DIR), "miolo")
  } else {
    dir = path.join(os.tmpdir(), `miolo-${uid !== undefined ? uid : "user"}`)
  }

  mkdirSync(dir, { recursive: true, mode: 0o700 })

  const st = lstatSync(dir)
  if (!st.isDirectory() || st.isSymbolicLink()) {
    throw new Error(`[miolo][pid] PID directory is not a regular directory: ${dir}`)
  }
  if (uid !== undefined && st.uid !== uid) {
    throw new Error(`[miolo][pid] PID directory is not owned by current user: ${dir}`)
  }
  try {
    chmodSync(dir, 0o700)
  } catch (_) {}

  return dir
}

export function pidFilePathFor(appName) {
  const dir = _ensurePrivatePidDir()
  const safeName = _sanitizeAppName(appName)
  return path.join(dir, `${safeName}.pid`)
}

export function pidFileCreate(appName) {
  const pidFilePath = pidFilePathFor(appName)
  const flags =
    fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_TRUNC | (fsConstants.O_NOFOLLOW || 0)

  const fd = openSync(pidFilePath, flags, 0o600)
  try {
    writeFileSync(fd, `${process.pid}\n`, { encoding: "utf8" })
  } finally {
    closeSync(fd)
  }
  return process.pid
}

export function pidFileRead(appName) {
  const pidFilePath = pidFilePathFor(appName)
  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0)
  const fd = openSync(pidFilePath, flags)
  let raw
  try {
    raw = readFileSync(fd, { encoding: "utf8" }).trim()
  } finally {
    closeSync(fd)
  }

  if (!/^[1-9]\d*$/.test(raw)) {
    throw new Error(`[miolo][pid] Invalid PID value in ${pidFilePath}`)
  }

  const pid = Number.parseInt(raw, 10)
  if (!Number.isSafeInteger(pid) || pid <= 1) {
    throw new Error(`[miolo][pid] Refusing unsafe PID value: ${pid}`)
  }

  return pid
}

export function pidFileRemove(appName) {
  try {
    const pidFilePath = pidFilePathFor(appName)
    unlinkSync(pidFilePath)
  } catch (_) {}
}
