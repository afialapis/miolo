import { readFileSync } from "node:fs"
import path from "node:path"
import { nanoid } from "nanoid"
import { fallbackIndexHTML } from "./fallbackIndex.mjs"

let _script_version
const get_script_version = () => {
  if (!_script_version) {
    _script_version = nanoid()
  }
  return _script_version
}

const _escape_html = (val) =>
  String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")

function _html_read(htmlFile) {
  if (!htmlFile) {
    return fallbackIndexHTML
  }
  try {
    const isProduction = process.env.NODE_ENV === "production"
    const proot = (p) => path.join(process.cwd(), p)
    const indexHTMLPath = proot(
      isProduction ? `${process.env.MIOLO_BUILD_CLIENT_DEST}/index.html` : htmlFile
    )

    const indexHTML = readFileSync(indexHTMLPath, "utf8")
    return indexHTML
  } catch (error) {
    console.error(`[miolo] Error reading HTML file ${htmlFile}: ${error}`)
    return fallbackIndexHTML
  }
}

function _feed_html(htmlString, client, context, ssr_html) {
  const safeJson = JSON.stringify(context ?? {})
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029")

  const contextScript = `<script>window.__CONTEXT = ${safeJson}</script>`
  const rootDiv = `<div id="root">${ssr_html}</div>`

  const webClient = client.startsWith("./")
    ? client.replace("./", "/")
    : client.startsWith("/")
      ? client
      : `/${client}`

  const linkTag =
    process.env.NODE_ENV === "production"
      ? `  <script src="${webClient}?v=${get_script_version()}" async></script>`
      : `  <script type="module" src="${webClient}"></script>`

  // head
  const headCloseTagRegex = /(<\/head>)/i
  htmlString = htmlString.replace(headCloseTagRegex, (match) => `${contextScript}\n${match}`)

  // body
  const bodyCloseTagRegex = /(<\/body>)/i
  htmlString = htmlString.replace(bodyCloseTagRegex, (match) => `${rootDiv}\n${linkTag}\n${match}`)

  return htmlString
}

// HTML renderer
export const ssr_html_renderer_make = async (
  app,
  ssrConfig,
  htmlFile,
  client,
  devRender = undefined
) => {
  const isProduction = process.env.NODE_ENV === "production"

  // check HTML
  const tmplHtml = _html_read(htmlFile)

  const ssr_html_renderer = async (ctx, context) => {
    let base_html = tmplHtml

    // prepare render() function for server entry

    // fallback function
    let render = (_ctx, _context) => ""
    // if vite and DEV
    if (!isProduction && app?.vite) {
      if (devRender) {
        const [dev_html, dev_render] = await devRender(app, ctx, base_html, ssrConfig)
        if (dev_render) {
          base_html = dev_html
          render = dev_render
        }
      }
      // if non-vite or prod
    } else {
      try {
        if (ssrConfig?.server !== "false") {
          render = (await import(ssrConfig.server)).render
        }
      } catch (error) {
        ctx.miolo.logger.error(
          `SSR Error for ${ssrConfig.server}:\n${error.toString()}\n${error.stack}`
        )
      }
    }

    // render the result
    let ssr_html = ""
    try {
      ssr_html = render(ctx, context)
    } catch (error) {
      ctx.miolo.logger.error(
        `SSR Error rendering server entry:\n${error.toString()}\n${error.stack}`
      )

      if (process.env.NODE_ENV === "production") {
        ssr_html = "<div>Internal Server Error</div>"
      } else {
        ssr_html = `
      <div>
        MIOLO: SSR Error: <pre>${_escape_html(error?.stack || error)}</pre>
      </div>
      `
      }
    }

    const parsed_html = _feed_html(base_html, client, context, ssr_html)

    return parsed_html
  }

  return ssr_html_renderer
}
