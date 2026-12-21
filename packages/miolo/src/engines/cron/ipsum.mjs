import fs from "node:fs"
import https from "node:https"
import path from "node:path"
import { cyan, green, yellow } from "tinguir"
import { normalize_ip } from "../../middleware/http/ip.mjs"

const _IPSUM_DEF_FOLDER = "/var/ipsum"
const _IPSUM_FILE_NAME = "ipsum.txt"
const _IPSUM_REMOTE_FILE = "https://raw.githubusercontent.com/stamparm/ipsum/master/ipsum.txt"
const _IPSUM_NLISTS = 1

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

/*function ipsum_download_file(callback, remote_file = _IPSUM_REMOTE_FILE) {
  fetch(remote_file).then(response => {
    response.text().then((content) => {
      callback(content)
    })
  })
}*/

export function ipsum_download_file(callback, remote_file = _IPSUM_REMOTE_FILE, logger) {
  const lerr = logger ? logger.error : console.error

  https
    .get(remote_file, (res) => {
      const data = []
      res
        .on("data", (chunk) => {
          data.push(chunk)
        })
        .on("end", () => {
          const content = Buffer.concat(data).toString()
          callback(content)
        })
    })
    .on("error", (err) => {
      lerr(`[cron][${cyan("IPsum")}] Error downloading remote file (${err.toString()})`)
      callback("")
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
          ips.push(ip)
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

function ipsum_update(folder = _IPSUM_DEF_FOLDER, callback, logger) {
  const lerr = logger ? logger.error : console.error
  const linf = logger ? logger.info : console.log

  if (!fs.existsSync(folder)) {
    lerr(`[cron][${cyan("IPsum")}] Folder ${folder} does not exist`)
    return
  }

  try {
    linf(`[cron][${cyan("IPsum")}] Updating file...`)

    ipsum_download_file((content) => {
      if (!content) {
        lerr(`[cron][${cyan("IPsum")}] Downloaded content is empty, keeping previous list`)
        return
      }
      const local_path = path.join(folder, _IPSUM_FILE_NAME)
      fs.writeFileSync(local_path, content, { encoding: "utf8", flag: "w" })

      const ntot = content.split("\n").length
      const ips = _ipsum_ips_from_content(content, logger)
      ipsum_set_ips(ips)
      const nfilt = ips.length
      linf(
        `[cron][${cyan("IPsum")}] File downloaded. ${ntot} ips on the list (${nfilt} appearing in ${_IPSUM_NLISTS} or more lists)`
      )

      if (callback) {
        callback(ips)
      }
    })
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
