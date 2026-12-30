import path from "node:path"
import { pidFileCreate, pidFileRemove } from "./pid.mjs"

export default async function start(appName, srvEntry) {
  // Start server
  const pkgPath = process.cwd()
  const entryFile = path.join(pkgPath, srvEntry)

  console.log(`[${appName}][start] Starting server from ${entryFile}...`)

  const srv_module = await import(entryFile)
  const server = srv_module.default

  const pid = pidFileCreate(appName)
  console.log(`[${appName}][start] Starting server. PID is ${pid}...`)

  let appInstance
  let shuttingDown = false
  const shutdown = async (signal) => {
    if (shuttingDown) return
    shuttingDown = true
    console.log(`[${appName}][start] Received ${signal}. Shutting down...`)
    try {
      if (typeof appInstance?.stop === "function") {
        await appInstance.stop()
      }
    } catch (err) {
      console.error(`[${appName}][start] Error during shutdown:`, err)
    } finally {
      pidFileRemove(appName)
      process.exit(0)
    }
  }

  process.once("SIGTERM", () => shutdown("SIGTERM"))
  process.once("SIGINT", () => shutdown("SIGINT"))

  appInstance = await server()
}
