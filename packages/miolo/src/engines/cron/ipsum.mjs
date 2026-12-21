import crypto from "node:crypto"
import fs from "node:fs"
import https from "node:https"
import path from "node:path"
import { cyan, green, yellow } from "tinguir"
import { normalize_ip } from "../../middleware/http/ip.mjs"

const _IPSUM_DEF_FOLDER = "/var/ipsum"
const _IPSUM_FILE_NAME = "ipsum.txt"
const _IPSUM_REMOTE_FILE = "https://raw.githubusercontent.com/stamparm/ipsum/master/ipsum.txt"
const _IPSUM_NLISTS = 1
const _IPSUM_MAX_BYTES = 10 * 1024 * 1024 // 10 MiB cap
const _IPSUM_TIMEOUT_MS = 15 * 1000

let _ipsum_ips_set = new Set()

export function ipsum_has_ip(ip) {
  return _ipsum_ips_set.has(ip)
}

export function ipsum_set_ips(ips) {
  const next = new Set()
  if (Array.isArray(ips)) {
    for (const raw of ips) {
      const normalized = normalize_ip(raw)
      if (normalized) {
        next.add(normalized)
      }
    }
  }
  _ipsum_ips_set = next
  return _ipsum_ips_set
}

function _is_valid_https_url(rawUrl) {
  try {
    const parsed = new URL(rawUrl)
    return parsed.protocol === "https:"
  } catch (_) {
    return false
  }
}

export function ipsum_download_file(
  callback,
  remote_file = _IPSUM_REMOTE_FILE,
  logger = undefined
) {
  const lerr = logger ? logger.error : console.error

  if (!_is_valid_https_url(remote_file)) {
    lerr(`[cron][${cyan("IPsum")}] Refusing non-HTTPS remote URL`)
    callback("")
    return
  }

  let settled = false
  const finish = (content) => {
    if (settled) return
    settled = true
    callback(content)
  }

  const req = https.get(remote_file, { timeout: _IPSUM_TIMEOUT_MS }, (res) => {
    if (res.statusCode !== 200) {
      lerr(`[cron][${cyan("IPsum")}] Remote download returned HTTP ${res.statusCode}, aborting`)
      res.resume()
      finish("")
      return
    }

    const chunks = []
    let totalBytes = 0

    res.on("data", (chunk) => {
      totalBytes += chunk.length
      if (totalBytes > _IPSUM_MAX_BYTES) {
        lerr(`[cron][${cyan("IPsum")}] Remote file exceeded ${_IPSUM_MAX_BYTES} bytes, aborting`)
        res.destroy()
        req.destroy()
        finish("")
        return
      }
      chunks.push(chunk)
    })

    res.on("end", () => {
      if (settled) return
      const content = Buffer.concat(chunks).toString("utf8")
      finish(content)
    })

    res.on("error", (err) => {
      lerr(`[cron][${cyan("IPsum")}] Stream error downloading remote file (${err.toString()})`)
      finish("")
    })
  })

  req.on("timeout", () => {
    lerr(`[cron][${cyan("IPsum")}] Download timed out after ${_IPSUM_TIMEOUT_MS}ms`)
    req.destroy()
    finish("")
  })

  req.on("error", (err) => {
    lerr(`[cron][${cyan("IPsum")}] Error downloading remote file (${err.toString()})`)
    finish("")
  })
}

function _ipsum_ips_from_content(content, logger) {
  const lerr = logger ? logger.error : console.error

  if (!content) {
    return []
  }

  try {
    const ips = []
    content
      .split("\n")
      .filter((line) => line.indexOf("#") < 0)
      .forEach((line) => {
        const [ip, nlists] = line.split("\t")
        if (parseInt(nlists, 10) >= _IPSUM_NLISTS) {
          const normalized = normalize_ip(ip)
          if (normalized) {
            ips.push(normalized)
          }
        }
      })
    return ips
  } catch (_) {
    lerr(`[cron][${cyan("IPsum")}] Error getting IPs from content`)
    return []
  }
}

function _ipsum_ips_from_file(folder = _IPSUM_DEF_FOLDER, logger) {
  const lerr = logger ? logger.error : console.error

  if (!fs.existsSync(folder)) {
    if (logger) {
      lerr(`[cron][${cyan("IPsum")}] Folder ${folder} does not exist`)
    }
    return []
  }

  const local_path = path.join(folder, _IPSUM_FILE_NAME)

  if (!fs.existsSync(local_path)) {
    if (logger) {
      lerr(`[cron][${cyan("IPsum")}] File ${local_path} does not exist`)
    }
    return []
  }

  const content = fs.readFileSync(local_path, { encoding: "utf8" })
  return _ipsum_ips_from_content(content, logger)
}

function _write_file_atomic_nofollow(folder, targetFileName, content) {
  const tmpName = `.${targetFileName}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`
  const tmpPath = path.join(folder, tmpName)
  const targetPath = path.join(folder, targetFileName)

  const flags =
    fs.constants.O_WRONLY |
    fs.constants.O_CREAT |
    fs.constants.O_EXCL |
    (fs.constants.O_NOFOLLOW || 0)

  const fd = fs.openSync(tmpPath, flags, 0o600)
  try {
    fs.writeFileSync(fd, content, { encoding: "utf8" })
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath)
    } catch (_) {}
    throw err
  } finally {
    fs.closeSync(fd)
  }

  try {
    fs.renameSync(tmpPath, targetPath)
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath)
    } catch (_) {}
    throw err
  }
}

function ipsum_update(folder = _IPSUM_DEF_FOLDER, callback, logger) {
  const lerr = logger ? logger.error : console.error
  const linf = logger ? logger.info : console.log

  if (!fs.existsSync(folder)) {
    lerr(`[cron][${cyan("IPsum")}] Folder ${folder} does not exist`)
    return
  }

  try {
    linf(`[cron][${cyan("IPsum")}] Updating file...`)

    ipsum_download_file(
      (content) => {
        if (!content) {
          lerr(`[cron][${cyan("IPsum")}] Downloaded content is empty, keeping previous list`)
          return
        }

        const ips = _ipsum_ips_from_content(content, logger)
        if (ips.length === 0) {
          lerr(
            `[cron][${cyan("IPsum")}] Downloaded content yielded 0 valid IPs, keeping previous list`
          )
          return
        }

        try {
          _write_file_atomic_nofollow(folder, _IPSUM_FILE_NAME, content)
        } catch (writeErr) {
          lerr(`[cron][${cyan("IPsum")}] Error writing file atomically: ${writeErr}`)
          return
        }

        const ntot = content.split("\n").length
        ipsum_set_ips(ips)
        const nfilt = ips.length
        linf(
          `[cron][${cyan("IPsum")}] File downloaded. ${ntot} ips on the list (${nfilt} appearing in ${_IPSUM_NLISTS} or more lists)`
        )

        if (callback) {
          callback(ips)
        }
      },
      _IPSUM_REMOTE_FILE,
      logger
    )
  } catch (error) {
    lerr(`[cron][${cyan("IPsum")}] Error ${error} updating the file`)
  }
}

export function ipsum_config() {
  return {
    name: "IPsum",
    cronTime: "0 0 * * *",
    onTick: async (miolo, _onCompleted) => {
      const folder = miolo.config.http.ratelimit.ipsum_folder || _IPSUM_DEF_FOLDER
      ipsum_update(
        folder,
        (ips) => {
          miolo.logger.debug(
            `[cron][${cyan("IPsum")}] File downloaded. ${green(ips.length)} ips will be ${yellow("blacklisted")}!`
          )
        },
        miolo.logger
      )
    },
    start: true
  }
}

export function ipsum_read_ips(folder = _IPSUM_DEF_FOLDER, callback, logger) {
  const ldbg = logger ? logger.debug : console.log
  const lwarn = logger ? logger.warn : console.log

  const ips = _ipsum_ips_from_file(folder, logger)
  if (ips.length > 0) {
    ipsum_set_ips(ips)
    if (callback) {
      callback(ips)
    }
    ldbg(`[cron][${cyan("IPsum")}] File contains ${ips.length} ips`)
    return ips
  } else {
    lwarn(`[cron][${cyan("IPsum")}] File is empty. Launching update...`)
    ipsum_update(folder, callback, logger)
    return []
  }
}
