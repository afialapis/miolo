import { ssr_context_builder_make } from "./context.mjs"
import { ssr_html_renderer_make } from "./html.mjs"
import { ssr_loader_make } from "./loader.mjs"

export async function init_ssr_render_middleware(app, config, devRender = undefined) {
  const ssrConfig = config.build.ssr
  const httpConfig = config.http
  const authConfig = config?.auth || {}
  const socketConfig = config?.socket || {}

  const ssr_build_context = ssr_context_builder_make(app, ssrConfig)
  const ssr_loader = ssr_loader_make(app, ssrConfig)
  const ssr_html_renderer = await ssr_html_renderer_make(
    app,
    ssrConfig,
    config.build.html,
    config.build.client,
    devRender
  )

  async function render_ssr_middleware(ctx) {
    // Only render SSR HTML pages on GET/HEAD; unmatched state-changing methods return 404
    if (ctx.method !== "GET" && ctx.method !== "HEAD") {
      ctx.status = 404
      ctx.body = { ok: false, error: "Not Found" }
      return
    }

    const isProd = process.env.NODE_ENV === "production"

    try {
      const clientConfig = {
        ...(isProd
          ? {}
          : {
              hostname: httpConfig?.hostname,
              port: httpConfig?.port
            }),
        catcher_url: httpConfig?.catcher_url,
        auth_method: ctx.session?.auth_method,
        log_level: isProd ? "warn" : ctx.miolo.logger.level,
        login_url:
          ctx.session?.auth_method === "google"
            ? authConfig?.passport?.google_url_login
            : authConfig?.passport?.local_url_login,
        logout_url:
          ctx.session?.auth_method === "google"
            ? authConfig?.passport?.google_url_logout
            : authConfig?.passport?.local_url_logout,
        socket: {
          enabled: socketConfig?.enabled === true,
          url: socketConfig?.config?.cli?.url || null,
          options: socketConfig?.config?.cli?.options || {}
        }
      }
      ctx.miolo.logger.debug(
        `[render-ssr] rendering an ${ctx?.session?.authenticated === true ? "authenticated" : "unauthenticated"} context...`
      )

      const ssr_data = await ssr_loader(ctx)
      const context = ssr_build_context(ctx, clientConfig, ssr_data)
      const rendered_html = await ssr_html_renderer(ctx, context)

      ctx.miolo.logger.debug(
        `[render-ssr] Returned body is ${Buffer.byteLength(rendered_html, "utf8")} bytes`
      )

      // Prevent Web Cache Deception on HTML responses carrying user/SSR context
      if (!ctx.response.get("Cache-Control")) {
        ctx.set("Cache-Control", "private, no-store, no-cache, must-revalidate")
      }
      ctx.vary("Cookie")
      ctx.type = "text/html"
      ctx.body = rendered_html
      ctx.status = 200
    } catch (e) {
      ctx.miolo?.logger?.error?.(`[render-ssr] Unexpected SSR error: ${e?.stack || e}`)
      ctx.type = "text/plain"
      ctx.status = 500
      ctx.body = isProd ? "Internal Server Error" : e?.stack || String(e || "Internal Server Error")
    }
  }

  app.use(render_ssr_middleware)
}
