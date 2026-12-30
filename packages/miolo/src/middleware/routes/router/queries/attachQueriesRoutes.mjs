import Joi from "joi"
import { diffObjs } from "../../../../engines/schema/diffObjs.mjs"
import { ensure_response_is_ok_data, query_string_to_json } from "../utils.mjs"

function attachQueriesRoutes(router, queriesConfigs, logger) {
  queriesConfigs.forEach((queriesConfig) => {
    const prefix = queriesConfig.prefix

    queriesConfig.routes.forEach((route) => {
      let url = !prefix ? `/${route.url}` : `/${prefix}/${route.url}`
      while (url.indexOf("//") >= 0) {
        url = url.replace(/\/\//g, "/")
      }

      const methodUpper = (route.method || "GET").toUpperCase()
      const routeAuth = route.auth
      const checkAuth =
        routeAuth.require === true ||
        (routeAuth.require === "read-only" && methodUpper !== "GET" && methodUpper !== "HEAD")

      logger.debug(
        `[router] Routing ${route.callback?.name || "callback"} to ${methodUpper} ${url}${checkAuth ? " (auth)" : ""}`
      )

      const _route_auth_callback = async (ctx) => {
        if (checkAuth) {
          const authenticated = ctx?.session?.authenticated === true
          if (!authenticated) {
            const statusCode = routeAuth.error_code || 401
            if (routeAuth.action === "error") {
              ctx.miolo.logger.error(`Unauthorized access. Throwing error ${statusCode}`)
              ctx.throw(statusCode, new Error("Unauthorized"), {})
            } else if (routeAuth.action === "redirect") {
              ctx.miolo.logger.warn(`Unauthorized access. Redirecting to ${routeAuth.redirect_url}`)
              ctx.redirect(routeAuth.redirect_url)
            } else {
              ctx.miolo.logger.error(`Route path ${route.url} specified auth but no action`)
              ctx.status = statusCode
              ctx.body = {
                ok: false,
                error: "Not authorized"
              }
            }
          }

          return authenticated
        }

        return true
      }

      const _route_callback = async (ctx) => {
        const authenticated = await _route_auth_callback(ctx)
        if (!authenticated) {
          return
        }

        const isProd = process.env.NODE_ENV === "production"

        try {
          try {
            if (
              (methodUpper === "GET" || methodUpper === "HEAD" || methodUpper === "DELETE") &&
              !ctx.request?.body
            ) {
              if (ctx.request.url.indexOf("?") > 0) {
                const fields = query_string_to_json(ctx.request.url)
                if (fields) {
                  ctx.request.body = fields
                }
              }
            }
          } catch (error) {
            ctx.miolo.logger.error(
              `[router] Error while trying to get query params for ${ctx.path}: ${error?.message || "?"}`
            )
          }

          let goon = true
          let goon_msg = ""
          let failedBefore
          if (route?.before) {
            if (Array.isArray(route.before)) {
              for (const before of route.before) {
                const res = await before(ctx)
                if (Array.isArray(res)) {
                  goon = !!res[0]
                  goon_msg = res[1] || ""
                } else {
                  goon = !!res
                }
                if (!goon) {
                  failedBefore = before
                  break
                }
              }
            } else {
              const res = await route.before(ctx)
              if (Array.isArray(res)) {
                goon = !!res[0]
                goon_msg = res[1] || ""
              } else {
                goon = !!res
              }
              if (!goon) {
                failedBefore = route.before
              }
            }

            if (!goon) {
              if (!ctx.status || ctx.status === 200 || ctx.status === 404) {
                ctx.status = 403
              }
              ctx.body = {
                ok: false,
                error:
                  goon_msg ||
                  `Route was aborted by a <before> callback (${failedBefore?.name || "anonymous"})`
              }
              return
            }
          }

          const inputSchema = route?.schema?.input

          if (inputSchema) {
            // Check schema is actually a schema
            if (!Joi.isSchema(inputSchema)) {
              ctx.miolo.logger.error(
                `[router] Expecting input schema at ${url} but something else was found (${typeof inputSchema})`
              )
              ctx.status = 500
              ctx.body = {
                ok: false,
                error: isProd ? "Internal Server Error" : "Invalid input schema"
              }
              return
            }

            try {
              // Avoid Joi object schema bypass when GET (no '?') or DELETE leaves body undefined
              const inputToValidate =
                ctx.request.body === undefined && inputSchema.type === "object"
                  ? {}
                  : ctx.request.body
              const v = inputSchema.validate(inputToValidate)

              if (v?.error) {
                ctx.miolo.logger.warn(
                  `[router] Input schema invalidated data for ${url}: ${v.error}\n${v.error.annotate(true)}`
                )
                ctx.status = 400
                ctx.body = {
                  ok: false,
                  error: v.error.toString()
                }
                return
              } else if (v?.value !== undefined && v?.value !== null) {
                ctx.miolo.logger.silly(
                  `[router] Input schema validated data for ${url} successfully`
                )
                ctx.request.body = v.value
              } else {
                const description = inputSchema.describe()

                // Check if schema was deliberately set to allow only null
                //  schema = Joi.any().allow(null)
                const isOnlyNull =
                  description.type === "any" &&
                  description.allow &&
                  description.allow.length === 1 &&
                  description.allow[0] === null

                if (isOnlyNull) {
                  ctx.miolo.logger.silly(
                    `[router] Input schema allowed null param to ${url} successfully`
                  )
                  ctx.request.body = v.value
                } else {
                  ctx.miolo.logger.warn(
                    `[router] Input schema rejected missing/empty input for ${url}`
                  )
                  ctx.status = 400
                  ctx.body = {
                    ok: false,
                    error: "Invalid input"
                  }
                  return
                }
              }
            } catch (error) {
              ctx.miolo.logger.error(
                `[router] Error validating input schema at ${url}: ${error?.message || error}`
              )
              ctx.status = 400
              ctx.body = {
                ok: false,
                error: isProd ? "Invalid input" : error?.message || String(error)
              }
              return
            }
          }

          const result = await route.callback(ctx, ctx.request.body)

          if (!route.keep_body) {
            if (ctx.body !== undefined) {
              ctx.body = ensure_response_is_ok_data(ctx, ctx.body)
            } else {
              ctx.body = ensure_response_is_ok_data(ctx, result)
            }
          }

          if (route?.after) {
            if (Array.isArray(route.after)) {
              for (const after of route.after) {
                const result = await after(ctx, ctx.body)
                ctx.body = ensure_response_is_ok_data(ctx, result)
              }
            } else {
              const result = await route.after(ctx, ctx.body)
              ctx.body = ensure_response_is_ok_data(ctx, result)
            }
          }

          // If body has no ok and read data, do not validate it
          if (ctx.body?.ok !== true || !ctx.body?.data) {
            return
          }

          const outputSchema = route?.schema?.output

          if (outputSchema) {
            // Check schema is actually a schema
            if (!Joi.isSchema(outputSchema)) {
              ctx.miolo.logger.error(
                `[router] Expecting output schema at ${url} but something else was found (${typeof outputSchema})`
              )
              ctx.status = 500
              ctx.body = {
                ok: false,
                error: isProd ? "Internal Server Error" : "Invalid output schema"
              }
              return
            }

            // perform validation over the result
            let v
            try {
              v = outputSchema.validate(ctx.body.data, { stripUnknown: true })
            } catch (uerror) {
              const error = `Unexpected error validating output data for ${url}: ${uerror?.message || uerror}`
              ctx.miolo.logger.warn(`[router] ${error}`)
              ctx.status = 500
              ctx.body = {
                ok: false,
                error: isProd ? "Internal Server Error" : error
              }
              return
            }

            // raise validation errors
            if (v?.error) {
              ctx.miolo.logger.warn(
                `[router] Output schema invalidated data for ${url}: ${v.error}\n${v.error.annotate(true)}`
              )
              ctx.status = 500
              ctx.body = {
                ok: false,
                error: isProd ? "Internal Server Error" : v.error.toString()
              }
              return
            }

            if (v?.value !== undefined && v?.value !== null) {
              const diff = diffObjs(ctx.body.data, v.value)
              if (diff) {
                ctx.miolo.logger.debug(`[router] Output schema has removed ${diff} for URL ${url}`)
              }

              ctx.miolo.logger.silly(
                `[router] Output schema validated data for ${url} successfully`
              )
              ctx.body.data = v.value
            }

            // check parsed value is ok
            if (v?.value === undefined || v?.value === null) {
              const description = outputSchema.describe()

              // Check if schema was deliberately set to allow only null
              //  schema = Joi.any().allow(null)
              const isOnlyNull =
                description.type === "any" &&
                description.allow &&
                description.allow.length === 1 &&
                description.allow[0] === null

              if (!isOnlyNull) {
                const cbName = route.callback?.name || url
                const error = `Output schema returned unknown result for ${cbName}`
                ctx.miolo.logger.warn(`[router][${cbName}] ${error}`)
                ctx.status = 500
                ctx.body = {
                  ok: false,
                  error: isProd ? "Internal Server Error" : error
                }
                return
              }
            }
          }
        } catch (error) {
          if (typeof error?.status === "number" && error.status >= 400) {
            throw error
          }
          const errToLog = error instanceof Error ? error : new Error(String(error))
          const cbName = route.callback?.name || "callback"
          ctx.miolo.logger.error(errToLog, {
            route: `Query ${cbName} (${ctx.method} ${url})`
          })
          ctx.status = 500
          ctx.body = {
            ok: false,
            error:
              isProd && error?.expose !== true
                ? "Internal Server Error"
                : error?.message || String(error)
          }
        }
      }

      const router_method = route.method.toLowerCase()

      router[router_method](url, (ctx) => _route_callback(ctx, route))
    })
  })
}

export default attachQueriesRoutes
