import { constants } from "node:zlib"
import { bodyParser as koa_body_parser } from "@koa/bodyparser"
import koa_compress from "koa-compress"

const DEFAULT_BODY_LIMIT = "1mb"

const init_body_middleware = (app, bodyConfig = {}) => {
  // Compress

  app.use(
    koa_compress({
      filter: (content_type) => content_type === "application/json" || content_type === "text/html",
      //threshold: 2048,
      gzip: {
        flush: constants.Z_SYNC_FLUSH
      },
      deflate: {
        flush: constants.Z_SYNC_FLUSH
      },
      br: false // disable brotli
    })
  )

  app.use(
    koa_body_parser({
      formLimit: bodyConfig?.formLimit || DEFAULT_BODY_LIMIT,
      jsonLimit: bodyConfig?.jsonLimit || DEFAULT_BODY_LIMIT,
      textLimit: bodyConfig?.textLimit || DEFAULT_BODY_LIMIT,
      bufferLimit: bodyConfig?.bufferLimit || DEFAULT_BODY_LIMIT
    })
  )
}

export { init_body_middleware }
