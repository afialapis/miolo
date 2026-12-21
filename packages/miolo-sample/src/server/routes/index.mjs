import Joi from "joi"
import { with_miolo_input_schema, with_miolo_output_schema } from "miolo"
import { r_todo_delete, r_todo_toggle_done, r_todo_upsave } from "./todos/mod.mjs"

import { r_todo_find, r_todo_last, r_todo_list } from "./todos/read.mjs"
import { r_todo_count_last_hours, r_todo_insert_fake } from "./todos/special.mjs"
import { r_change_password, r_forgot, r_reset_password, r_user_save } from "./users/user.mjs"

const auth = {
  require: true,
  action: "error",
  error_code: 401
}

export default [
  {
    prefix: "api",
    auth,
    routes: [
      {
        method: "POST",
        url: "/user/forgot",
        auth: { require: false },
        callback: r_forgot,
        schema: {
          input: Joi.object({
            email: Joi.string().trim().email().max(254).required()
          })
        }
      },
      {
        method: "POST",
        url: "/user/reset-password",
        auth: { require: false },
        callback: r_reset_password,
        schema: {
          input: Joi.object({
            token: Joi.string().hex().length(64).required(),
            password: Joi.string().min(8).max(256).required()
          })
        }
      },
      {
        method: "POST",
        url: "/user/chpwd",
        auth,
        callback: r_change_password,
        schema: {
          input: Joi.object({
            passwords: Joi.object({
              current: Joi.string().min(1).max(256).required(),
              new: Joi.string().min(8).max(256).required()
            }).required()
          })
        }
      },
      {
        method: "POST",
        url: "/user/save",
        auth,
        callback: r_user_save,
        schema: {
          input: Joi.object({
            name: Joi.string().trim().min(1).max(120).required()
          })
        }
      },

      { method: "GET", url: "/todo/list", auth, callback: r_todo_list },
      { method: "GET", url: "/todo/last", auth, callback: r_todo_last },
      { method: "GET", url: "/todo/findone", auth, callback: r_todo_find },
      { method: "POST", url: "/todo/upsave", auth, callback: r_todo_upsave },
      { method: "POST", url: "/todo/delete", auth, callback: r_todo_delete },
      {
        method: "POST",
        url: "/todo/toggle",
        auth,
        callback: r_todo_toggle_done
      },

      {
        url: "/todo/last_hours",
        method: "GET",
        auth,
        // Passing schema on the route definition
        callback: r_todo_count_last_hours,
        schema: {
          input: Joi.object({
            hours: Joi.number().min(1).max(24)
          }),
          output: Joi.object({
            count: Joi.number()
          })
        }
      },
      {
        url: "/todo/fake",
        method: "POST",
        // Wrapping function with the schema
        callback: with_miolo_output_schema(
          with_miolo_input_schema(
            r_todo_insert_fake,
            Joi.object({
              done: Joi.bool().optional().default(false)
            })
          ),
          Joi.object({
            ok: Joi.bool(),
            data: Joi.object({
              id: Joi.number()
            })
          })
        ),
        auth
      }
    ]
  }
]
