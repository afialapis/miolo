import nodemailer from "nodemailer"
import {
  email_queue_an_email,
  email_queue_handle_failure,
  email_queue_pop_pendings,
  email_queue_remove_ids
} from "./queue.mjs"

const _logi = (logger, msg) => (logger?.info ? logger.info(msg) : console.log(msg))
const _logs = (logger, msg) => (logger?.silly ? logger.silly(msg) : console.log(msg))
const _loge = (logger, msg) => (logger?.error ? logger.error(msg) : console.error(msg))

const _format_err = (error) => {
  if (!error) return "Unknown error"
  const parts = [error?.code, error?.responseCode, error?.message || String(error)].filter(Boolean)
  return parts.join(" - ")
}

export function _init_emailer_transporter({ options, defaults, silent }) {
  const nmailer = nodemailer.createTransport(options, defaults)

  function verify_emailer(logger = undefined) {
    if (silent === true) {
      return
    }
    _logs(logger, "[emailer] Verifying...")
    nmailer.verify((error, _success) => {
      if (error) {
        _loge(logger, `[emailer] Verifying ERROR: ${_format_err(error)}`)
      } else {
        _logs(logger, "[emailer] Verified OK: Server is ready to take our messages")
      }
    })
  }

  async function send_email(mail, logger = undefined) {
    if (silent === true) {
      _logi(logger, "[emailer] *********************************")
      _logi(logger, "[emailer] This mail will not be send (emailing is disabled):")
      _logi(logger, `[emailer] From: ${mail?.from || "?"}`)
      _logi(logger, `[emailer] To: ${mail?.to || "?"}`)
      _logi(logger, `[emailer] Subject: ${mail?.subject || "?"}`)
      _logi(logger, "[emailer] Mail body:")
      _logi(logger, mail?.text || mail?.html || "--empty--")
      _logi(logger, "[emailer] *********************************")

      return {
        ok: true,
        silent: true,
        error: undefined,
        messageId: undefined
      }
    } else {
      try {
        const info = await nmailer.sendMail(mail)
        info.ok = info?.messageId !== undefined

        return info
      } catch (error) {
        _loge(
          logger,
          `[emailer] Error sending email: ${mail?.from || ""} => ${mail?.to || ""} (${mail?.subject || ""}): ${_format_err(error)}`
        )

        return {
          ok: false,
          silent: false,
          error,
          messageId: undefined
        }
      }
    }
  }

  function queue_email(mail, logger = undefined) {
    if (silent === true) {
      _logi(logger, "[emailer] *********************************")
      _logi(logger, "[emailer] This mail will not be queued (emailing is disabled):")
      _logi(logger, `[emailer] From: ${mail?.from || "?"}`)
      _logi(logger, `[emailer] To: ${mail?.to || "?"}`)
      _logi(logger, `[emailer] Subject: ${mail?.subject || "?"}`)
      _logi(logger, "[emailer] Mail body:")
      _logi(logger, mail?.text || mail?.html || "--empty--")
      _logi(logger, "[emailer] *********************************")

      return {
        ok: true,
        silent: true,
        error: undefined,
        messageId: undefined
      }
    } else {
      try {
        const q = email_queue_an_email(mail, logger)
        _logs(
          logger,
          `[emailer] Queued email: ${mail?.from || ""} => ${mail?.to || ""} (${mail?.subject || ""})`
        )

        return {
          ok: q.ok,
          silent: false,
          error: q.error,
          messageId: q.id
        }
      } catch (error) {
        _loge(
          logger,
          `[emailer] Error queueing email: ${mail?.from || ""} => ${mail?.to || ""} (${mail?.subject || ""}): ${_format_err(error)}`
        )

        return {
          ok: false,
          silent: false,
          error,
          messageId: undefined
        }
      }
    }
  }

  async function queue_send_emails(logger = undefined) {
    const pending = email_queue_pop_pendings(logger)
    if (pending.length <= 0) {
      return 0
    }
    try {
      _logi(logger, `[emailer] Sending emails queue (${pending.length} emails)`)

      // const emailString = await client.lPop('email_queue')
      // if (!emailString) break
      // const email = JSON.parse(emailString)

      let sentCount = 0
      for (const email of pending) {
        if (email.count > 1) {
          _logs(
            logger,
            `[emailer] Sending queued and stacked email [${email.subject}](x${email.count})...`
          )
          email.subject = `${email.subject} (x${email.count})`
        } else {
          _logs(logger, `[emailer] Sending queued email [${email.subject}]...`)
        }

        const res = await send_email(email, logger)
        _logs(logger, `[emailer] Queued email [${email.subject}] sent ${res.ok ? "OK" : "NOT OK"}`)
        if (res.ok) {
          email_queue_remove_ids(email.ids, logger)
          sentCount += 1
        } else {
          email_queue_handle_failure(email.ids, logger)
        }
      }
      _logs(logger, `[emailer] Sent emails ${sentCount}/${pending.length} from queue`)
      return sentCount
    } catch (error) {
      _loge(logger, `[emailer] Error sending emails queue: ${error}`)
      return -1
    }
  }

  const emailer = {
    send: send_email,
    verify: verify_emailer,
    queue_email,
    queue_send_emails,
    options,
    defaults,
    silent
  }
  return emailer
}

const _cache = {}

export function init_emailer_transporter({ options, defaults, silent }, logger = undefined) {
  const ckey = JSON.stringify({ options, defaults, silent })
  if (ckey in _cache) {
    return _cache[ckey]
  }

  _cache[ckey] = _init_emailer_transporter({ options, defaults, silent }, logger)
  return _cache[ckey]
}
