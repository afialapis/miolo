import { v4 as uuidv4 } from "uuid"

const MAX_EMAIL_QUEUE_SIZE = 500
const MAX_EMAIL_RETRIES = 3

export const EMAIL_QUEUE = {}

export function email_queue_an_email(email, logger = undefined) {
  const _loge = logger?.error || console.error

  try {
    if (Object.keys(EMAIL_QUEUE).length >= MAX_EMAIL_QUEUE_SIZE) {
      return { ok: false, id: null, error: "Email queue full" }
    }
    const id = uuidv4()
    const emailData = { id, ...email, sent: false, retries: 0 }
    EMAIL_QUEUE[id] = emailData
    return { ok: true, id }
  } catch (error) {
    _loge(`[emailer] Error al guardar en la cola: ${error}`)
    return { ok: false, id: null, error }
  }
}

export function email_queue_pop_pendings(_logger = undefined) {
  const grouped = new Map()

  Object.values(EMAIL_QUEUE)
    .filter((e) => !e.sent)
    .forEach(({ id: eid, from, to, subject, text, html }) => {
      const key = `${from}_${to}_${subject}`

      if (!grouped.has(key)) {
        grouped.set(key, {
          to_subject_key: key,
          from,
          to,
          subject,
          text,
          html,
          count: 0,
          ids: []
        })
      }

      const entry = grouped.get(key)
      entry.count++
      entry.ids.push(eid)

      // Mark as in-flight / sent
      try {
        EMAIL_QUEUE[eid].sent = true
      } catch (_) {}
    })

  return Array.from(grouped.values())
}

export function email_queue_remove_ids(eids, _logger = undefined) {
  for (const eid of eids) {
    delete EMAIL_QUEUE[eid]
  }
}

export function email_queue_handle_failure(eids, _logger = undefined) {
  for (const eid of eids) {
    const item = EMAIL_QUEUE[eid]
    if (!item) continue
    item.retries = (item.retries || 0) + 1
    if (item.retries >= MAX_EMAIL_RETRIES) {
      delete EMAIL_QUEUE[eid]
    } else {
      item.sent = false
    }
  }
}
