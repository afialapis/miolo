// "use strict";

import util from "node:util"
import { uncolor } from "tinguir"
import winston from "winston"
import buildErrorEmailBody from "./buildErrorEmailBody.mjs"
import { sanitize_log_str } from "./redact.mjs"

function init_logger_to_mail(config, emailer) {
  const MailerLogger = function (options) {
    winston.Transport.call(this, options)
    options = options || {}

    this.level = config.level || "info"
    this.ename = config?.name || emailer.defaults.name
    this.to = config.to || emailer.defaults.to
    this.from = config.from || emailer.defaults.from
    this.humanReadableUnhandledException = options.humanReadableUnhandledException || true
    this.handleExceptions = options.handleExceptions || true
    this.json = options.json || false
    this.colorize = options.colorize || false
  }

  /** @extends winston.Transport */
  util.inherits(MailerLogger, winston.Transport)

  //
  // Expose the name of this Transport on the prototype
  //
  MailerLogger.prototype.name = "MailerLogger"

  MailerLogger.prototype.log = function (info, callback) {
    const rawMsg = typeof info?.message === "string" ? info.message : String(info?.message ?? "")

    // Avoid infinite error-to-email feedback loops when SMTP itself fails
    if (uncolor(rawMsg).includes("[emailer]")) {
      this.emit("logged")
      callback(null, true)
      return
    }

    let title = ""
    try {
      const firstLine = rawMsg.split(/\r?\n/)[0]
      title = sanitize_log_str(uncolor(firstLine), 160)
    } catch (err) {
      title = `Could not create a title for the error (${sanitize_log_str(err?.toString?.(), 80)})`
    }

    let body = rawMsg
    try {
      body = uncolor(body)
    } catch (_) {}

    const html = buildErrorEmailBody(info)

    try {
      const prefix = sanitize_log_str(config?.name || "", 40)
      const routePrefix = info?.route
        ? `${sanitize_log_str(uncolor(String(info.route)), 80)} - `
        : ""
      const subject = sanitize_log_str(
        `${prefix} [${String(info?.level || "error").toUpperCase()}] ${routePrefix}${title}`,
        200
      )

      const mail = {
        from: this.from,
        to: this.to,
        subject: subject,
        text: body,
        html: html
      }

      emailer.queue_email(mail)
      this.emit("logged")
      callback(null, true)
    } catch (_) {
      this.emit("logged")
      callback(null, true)
    }
  }

  return MailerLogger
}

export { init_logger_to_mail }
