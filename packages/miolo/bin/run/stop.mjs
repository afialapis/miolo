import { pidFileRead, pidFileRemove } from "./pid.mjs"

const _sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function _isProcessAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    // EPERM means process exists but belongs to another user; ESRCH means gone
    return err?.code === "EPERM"
  }
}

export default async function stop(appName) {
  console.log(`[${appName}][stop] Stopping server...`)

  let pid
  try {
    pid = pidFileRead(appName)
  } catch (err) {
    console.log(`[${appName}][stop] No current process to stop`)
    if (err?.code !== "ENOENT") {
      console.error(err)
    }
    return 0
  }

  if (pid === process.pid) {
    console.error(`[${appName}][stop] Refusing to stop current process PID ${pid}`)
    return 0
  }

  try {
    console.log(`[${appName}][stop] Sending SIGTERM to PID ${pid}`)
    process.kill(pid, "SIGTERM")
  } catch (err) {
    if (err?.code === "ESRCH") {
      console.log(`[${appName}][stop] Process PID ${pid} is already stopped`)
      pidFileRemove(appName)
      return 0
    }
    console.error(`[${appName}][stop] Failed to signal PID ${pid}:`, err)
    return 0
  }

  const timeoutMs = Math.max(
    100,
    Number.parseInt(process.env.MIOLO_STOP_TIMEOUT_MS || "5000", 10) || 5000
  )
  const deadline = Date.now() + timeoutMs

  while (Date.now() < deadline) {
    if (!_isProcessAlive(pid)) {
      pidFileRemove(appName)
      console.log(`[${appName}][stop] Process PID ${pid} exited cleanly`)
      return 1
    }
    await _sleep(100)
  }

  // Process did not exit in time -> escalate to SIGKILL
  try {
    console.warn(
      `[${appName}][stop] Process PID ${pid} did not exit after ${timeoutMs}ms, sending SIGKILL`
    )
    process.kill(pid, "SIGKILL")
  } catch (err) {
    if (err?.code !== "ESRCH") {
      console.error(`[${appName}][stop] Failed to SIGKILL PID ${pid}:`, err)
    }
  }

  pidFileRemove(appName)
  return 1
}
