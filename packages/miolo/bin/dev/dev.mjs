import { fork } from "node:child_process"
import path from "node:path"
import { fileURLToPath } from "node:url"

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

let serverProcess = null
let isShuttingDown = false
// let retryCount = 0
// const maxRetries = 5

function _isProcessRunning(pid) {
  try {
    process.kill(pid, 0) // Sending a signal 0 does nothing but checks if the process exists
    return true
  } catch (_) {
    return false
  }
}

function _shutdownDevServer(appName, signal) {
  if (isShuttingDown) return
  isShuttingDown = true

  const pidToKill = serverProcess ? serverProcess.pid : null
  if (!pidToKill) {
    process.exit(0)
  }

  console.log(`[${appName}][dev] Received ${signal}. Stopping server (PID ${pidToKill})...`)
  try {
    process.kill(pidToKill, "SIGTERM")
  } catch (_) {}

  setTimeout(() => {
    if (_isProcessRunning(pidToKill)) {
      try {
        process.kill(pidToKill, "SIGKILL")
      } catch (_) {}
    }
    process.exit(0)
  }, 2000).unref()
}

async function startDevServerProcess({ appName, debug }) {
  const serverPath = path.join(__dirname, "./dev_start.mjs")

  const execArgv = []
  if (debug === true) {
    const newDebugPort = process.debugPort + 1
    const debugHost = process.env?.IS_DOCKER === "true" ? "0.0.0.0:" : ""
    console.log(
      `[${appName}][dev] Debugging enabled. Attaching debugger to child process on port ${newDebugPort}`
    )
    execArgv.push(`--inspect=${debugHost}${newDebugPort}`)
  }

  serverProcess = fork(serverPath, [], {
    execArgv: execArgv
  })

  console.log(
    `[${appName}][dev] Server process started with pid ${serverProcess.pid} from ${process.pid}`
  )

  serverProcess.on("exit", (code, args) => {
    console.log(`[${appName}][dev] Server process exited with code ${code} -  ${args}`)
    serverProcess = null
    if (isShuttingDown) {
      process.exit(code ?? 0)
    }
    // Puedes implementar lógica de reintento aquí si es necesario
    //  if (code !== 0 && retryCount < maxRetries) {
    //    retryCount++
    //    console.log(`[${serverName}][dev] Attempting to restart server (${retryCount}/${maxRetries})...`)
    //    // Espera un breve tiempo antes de intentar reiniciar
    //    await new Promise(resolve => setTimeout(resolve, 2000))
    //    startDevServerProcess({ entry, serverName })
    //  } else if (code !== 0) {
    //    console.error(`[${serverName}][dev] Server failed to start after ${maxRetries} retries. Exiting.`)
    //    process.exit(1)
    //  }
  })

  serverProcess.on("message", (message) => {
    if (message === "miolo_restart") {
      console.log(`[${appName}][dev] Received restart signal. Restarting server...`)

      const pidToKill = serverProcess ? serverProcess.pid : null
      if (pidToKill) {
        console.log(`[${appName}][dev] Killing process with PID: ${pidToKill}`)
        // Clean kill
        process.kill(pidToKill, "SIGTERM")

        // Harder if still alive
        setTimeout(() => {
          if (_isProcessRunning(pidToKill)) {
            process.kill(pidToKill, "SIGKILL")
          }
        }, 2000)
      }

      startDevServerProcess({ appName, debug }) // Inicia un nuevo proceso
    }
  })
}

export default async function (appName = undefined, debug = false) {
  // Based on command line params or .env
  appName = appName || process.env.MIOLO_NAME
  if (appName) {
    process.title = `${appName}-dev`
  }

  process.once("SIGINT", () => _shutdownDevServer(appName, "SIGINT"))
  process.once("SIGTERM", () => _shutdownDevServer(appName, "SIGTERM"))

  console.log(`[${appName}][dev] Running DEV server`)
  await startDevServerProcess({ appName, debug })
}
