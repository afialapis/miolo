import tailwindVite from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import koaConnect from "koa-connect"
// import { resolve } from 'path'
import { createServer } from "vite"

// Vite Dev Server
export async function init_vite_dev_server_middleware(app, viteConfig) {
  const isProduction = process.env.NODE_ENV === "production"
  let vite

  if (!isProduction) {
    // const tailwindConfigPath = resolve(process.cwd(), 'tailwind.config.js')
    // const tailwindConfig = await import(tailwindConfigPath)

    const serverConfig = viteConfig?.server || {}
    const watchConfig = viteConfig?.watch || viteConfig?.vite?.watch || {}
    delete viteConfig?.server
    delete viteConfig?.watch

    const httpPort = Number(process.env?.MIOLO_PORT || 8001)
    const devPort = Number(process.env?.MIOLO_DEV_PORT || httpPort - 1000)

    vite = await createServer({
      server: {
        middlewareMode: true,
        host: process.env?.IS_DOCKER === "true" ? "0.0.0.0" : undefined,
        port: httpPort,
        hmr: {
          port: devPort
        },
        watch: {
          // During tests (and in Docker bind mounts) chokidar can miss rapid
          // change events, so enforce polling for consistency
          usePolling: true,
          interval: 100,
          ...watchConfig
        },
        ...serverConfig
      },
      appType: "custom",
      plugins: [
        react({
          babel: {
            plugins: [["@babel/plugin-proposal-decorators", { legacy: true }]]
          }
        }),
        tailwindVite(
          // @tailwindcss/vite does not accept params
          //{config: tailwindConfig}
        )
      ],
      ...(viteConfig || {}),
      //
      base: viteConfig?.base || "/",
      root: viteConfig?.root || process.cwd()
    })

    app.use(koaConnect(vite.middlewares))
  }

  app.vite = vite
}
