import { query_string_to_json } from "../utils.mjs"

const SQL_IDENTIFIER_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/

function _is_plain_object(val) {
  return val !== null && typeof val === "object" && !Array.isArray(val)
}

function _is_valid_scalar_id(id) {
  return (
    (typeof id === "number" && Number.isFinite(id)) ||
    (typeof id === "string" && id.trim().length > 0)
  )
}

function _bad_request(message) {
  const err = new Error(message)
  err.status = 400
  err.expose = true
  return err
}

async function _validate_distinct_field(model, field) {
  if (typeof field !== "string" || !SQL_IDENTIFIER_RE.test(field)) {
    return false
  }
  if (typeof model.loadDefinition === "function") {
    await model.loadDefinition()
  }
  const allowedFields = Array.isArray(model.fields) ? model.fields : []
  return allowedFields.includes(field)
}

async function _ensure_id_column(model) {
  if (typeof model.loadDefinition === "function") {
    await model.loadDefinition()
  }
  if (Array.isArray(model.fields) && model.fields.length > 0 && !model.fields.includes("id")) {
    throw _bad_request("Model does not support id-based mutation")
  }
}

function _filter_writable_params(params, route) {
  const out = { ...params }
  if (Array.isArray(route.writableFields) && route.writableFields.length > 0) {
    const allowed = new Set(route.writableFields)
    for (const key of Object.keys(out)) {
      if (key !== "id" && !allowed.has(key)) {
        delete out[key]
      }
    }
  }
  if (Array.isArray(route.readonlyFields) && route.readonlyFields.length > 0) {
    for (const key of route.readonlyFields) {
      if (key !== "id") {
        delete out[key]
      }
    }
  }
  return out
}

function attachCrudRoutes(router, crudConfigs, logger) {
  crudConfigs.forEach((crudConfig) => {
    const prefix = crudConfig.prefix

    crudConfig.routes.forEach((route) => {
      const _pack_body_field = (data) => {
        if (route.bodyField === undefined) {
          return { data }
        }
        return {
          bodyField: route.bodyField,
          [route.bodyField]: data
        }
      }

      const _crud_auth_callback = async (ctx, op) => {
        const authenticated = ctx?.session?.authenticated === true

        const auth = route.auth
        const checkAuth = auth.require === true || (auth.require === "read-only" && op === "w")

        if (checkAuth) {
          if (!authenticated) {
            const statusCode = auth.error_code || 401
            if (auth.action === "error") {
              ctx.miolo.logger.error(`[router] Unauthorized access. Throwing error ${statusCode}`)
              ctx.throw(statusCode, new Error("Unauthorized"), {})
            } else if (auth.action === "redirect") {
              ctx.miolo.logger.warn(
                `[router] Unauthorized access. Redirecting to ${auth.redirect_url}`
              )
              ctx.redirect(auth.redirect_url)
            } else {
              ctx.miolo.logger.error(`[router] Crud path ${route.url} specified auth but no action`)
              ctx.status = statusCode
              ctx.body = {
                ok: false,
                error: "Unauthorized"
              }
            }
          }
          return authenticated
        }

        return true
      }

      const _crud_callback = async (ctx, op, callback) => {
        const authenticated = await _crud_auth_callback(ctx, op)
        if (!authenticated) {
          return
        }

        const model = await ctx.miolo.db.get_model(route.name)

        if (!model) {
          ctx.miolo.logger.error(`[router] Could not get model for ${route.name}`)
          throw new Error(`[router] Could not get model for ${route.name}`)
        }

        let data = {}
        try {
          let goon = true
          if (route?.before) {
            if (Array.isArray(route.before)) {
              for (const before of route.before) {
                goon = await before(ctx)
                if (!goon) {
                  break
                }
              }
            } else {
              goon = await route.before(ctx)
            }
          }

          if (!goon) {
            if (!ctx.status || ctx.status === 200 || ctx.status === 404) {
              ctx.status = 403
            }
            ctx.body = {
              ok: false,
              error: "Not allowed"
            }
            return
          }

          const uid = ctx?.session?.user?.id
          let fieldNames = {}
          if (route.useUserFields.use === true) {
            fieldNames = route.useUserFields.fieldNames
          }

          const uinfo = {
            uid: uid,
            fieldNames
          }

          data = await callback(model, uinfo)

          if (route?.after) {
            if (Array.isArray(route.after)) {
              for (const after of route.after) {
                data = await after(ctx, data)
              }
            } else {
              data = await route.after(ctx, data)
            }
          }
        } catch (error) {
          if (error?.status === 400) {
            ctx.status = 400
            ctx.body = {
              ok: false,
              error: error.expose ? error.message : "Bad Request"
            }
            return
          }
          if (typeof error?.status === "number" && error.status >= 400) {
            throw error
          }
          const errToLog = error instanceof Error ? error : new Error(String(error))
          ctx.miolo.logger.error(errToLog, {
            route: `CRUD ${route.name}-${op} (${ctx.method} ${ctx.path})`
          })
          ctx.status = 500
          ctx.body = {
            ok: false,
            error: "Internal Server Error"
          }
          return
        }

        ctx.body = { ok: true, ..._pack_body_field(data) }
      }

      const route_read = async (ctx) => {
        await _crud_callback(ctx, "r", async (model, _uinfo) => {
          const params = query_string_to_json(ctx.request.url)
          // TODO : handle transactions
          const options = { transaction: undefined }
          const data = await model.read(params, options)
          return data
        })
      }

      const route_key_list = async (ctx) => {
        await _crud_callback(ctx, "r", async (model, _uinfo) => {
          // TODO : handle transactions
          const params = query_string_to_json(ctx.request.url)
          const options = { transaction: undefined }
          const data = await model.keyList(params, options)
          return data
        })
      }

      const route_find = async (ctx) => {
        await _crud_callback(ctx, "r", async (model, _uinfo) => {
          const params = query_string_to_json(ctx.request.url)
          // TODO : handle transactions
          const options = { transaction: undefined }
          const data = await model.find(params.id, options)
          return data
        })
      }

      const route_distinct = async (ctx) => {
        await _crud_callback(ctx, "r", async (model, _uinfo) => {
          const { distinct_field: field, ...filterParams } =
            query_string_to_json(ctx.request.url) || {}

          const isValidField = await _validate_distinct_field(model, field)
          if (!isValidField) {
            ctx.miolo.logger.warn(
              `[router] Invalid distinct_field rejected on CRUD ${route.name}: ${JSON.stringify(field)}`
            )
            throw _bad_request("Invalid distinct_field")
          }

          // TODO : handle transactions
          const options = { transaction: undefined }
          const data = await model.distinct(field, filterParams, options)
          return data
        })
      }

      const route_save = async (ctx) => {
        await _crud_callback(ctx, "w", async (model, uinfo) => {
          if (!_is_plain_object(ctx.request.body)) {
            throw _bad_request("Request body must be a JSON object")
          }
          const params = _filter_writable_params(ctx.request.body, route)
          if (uinfo?.fieldNames?.created_by) {
            params[uinfo.fieldNames.created_by] = uinfo.uid
          }
          // TODO : handle transactions
          const options = { transaction: undefined }
          const data = await model.insert(params, options)
          return data
        })
      }

      const route_update = async (ctx) => {
        await _crud_callback(ctx, "w", async (model, uinfo) => {
          if (!_is_plain_object(ctx.request.body)) {
            throw _bad_request("Request body must be a JSON object")
          }
          if (!_is_valid_scalar_id(ctx.request.body.id)) {
            throw _bad_request("Valid scalar 'id' is required for update")
          }
          await _ensure_id_column(model)

          const params = _filter_writable_params(ctx.request.body, route)
          // Prevent ownership tampering on update when useUserFields is enabled
          if (uinfo?.fieldNames?.created_by) {
            delete params[uinfo.fieldNames.created_by]
          }
          if (uinfo?.fieldNames?.last_update_by) {
            params[uinfo.fieldNames.last_update_by] = uinfo.uid
          }
          // TODO : handle transactions
          const options = { transaction: undefined }
          const data = await model.update(params, { id: params.id }, options)
          return data
        })
      }

      const route_delete = async (ctx) => {
        await _crud_callback(ctx, "w", async (model, _uinfo) => {
          if (!_is_plain_object(ctx.request.body)) {
            throw _bad_request("Request body must be a JSON object")
          }
          if (!_is_valid_scalar_id(ctx.request.body.id)) {
            throw _bad_request("Valid scalar 'id' is required for delete")
          }
          await _ensure_id_column(model)

          // TODO : handle transactions
          const options = { transaction: undefined }
          const data = await model.delete({ id: ctx.request.body.id }, options)
          return data
        })
      }

      let url = !prefix ? `/${route.url}` : `/${prefix}/${route.url}`

      while (url.indexOf("//") >= 0) {
        url = url.replace(/\/\//g, "/")
      }

      logger.debug(`[router] Routing table ${route.name} to ${url}`)

      const allowRead = route.mode.indexOf("r") >= 0
      const allowDelete = route.mode.indexOf("w") >= 0
      const allowUpsave = route.mode.indexOf("u") >= 0 || allowDelete

      if (allowRead) {
        router.get(`${url}/find`, (ctx) => route_find(ctx))
        router.get(`${url}/read`, (ctx) => route_read(ctx))
        router.get(`${url}/distinct`, (ctx) => route_distinct(ctx))
        router.get(`${url}/key_list`, (ctx) => route_key_list(ctx))
      }

      if (allowUpsave) {
        router.post(`${url}/save`, (ctx) => route_save(ctx))
        router.post(`${url}/update`, (ctx) => route_update(ctx))
      }
      if (allowDelete) {
        router.post(`${url}/delete`, (ctx) => route_delete(ctx))
      }
    })
  })
}

export default attachCrudRoutes
