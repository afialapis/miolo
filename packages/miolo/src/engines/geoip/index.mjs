import fs from "node:fs"
import { Reader } from "@maxmind/geoip2-node"

const GEOIP_RETRY_BACKOFF_MS = 5 * 60 * 1000 // 5 minutes before retrying a failed DB load

let _geoip_reader
let _geoip_failed_until = 0

const _geoip_def_local_ips = [
  "127.0.0.1",
  "::1",
  "172.19.0.1" // Docker inner - probably healthcheck
]

function _is_private_or_loopback_ip(ip) {
  if (typeof ip !== "string" || ip.length === 0) {
    return true
  }
  const lower = ip.toLowerCase()
  if (
    lower === "::1" ||
    lower.startsWith("127.") ||
    lower.startsWith("10.") ||
    lower.startsWith("192.168.") ||
    lower.startsWith("169.254.") ||
    lower.startsWith("fe80:") ||
    lower.startsWith("fc") ||
    lower.startsWith("fd")
  ) {
    return true
  }
  if (lower.startsWith("172.")) {
    const secondOctet = Number.parseInt(lower.split(".")[1], 10)
    if (secondOctet >= 16 && secondOctet <= 31) {
      return true
    }
  }
  return false
}

function _geoip_is_local(ip, local_ips = []) {
  if (_is_private_or_loopback_ip(ip)) {
    return true
  }
  const all_local_ips = [..._geoip_def_local_ips, ...(local_ips || [])]
  return all_local_ips.includes(ip)
}

function _geoip_init(db = "/var/lib/GeoIP/GeoLite2-City.mmdb", logger = console) {
  if (_geoip_reader !== undefined) {
    return _geoip_reader
  }
  const now = Date.now()
  if (now < _geoip_failed_until) {
    return undefined
  }
  try {
    const dbBuffer = fs.readFileSync(db)
    _geoip_reader = Reader.openBuffer(dbBuffer)
    _geoip_failed_until = 0
    return _geoip_reader
  } catch (error) {
    _geoip_failed_until = now + GEOIP_RETRY_BACKOFF_MS
    logger.warn(`[geoip] Error initing DB (${db}): ${error?.message || error}`)
    return undefined
  }
}

export const geoip_localize_ip = (ip, config, logger = console) => {
  if (_geoip_is_local(ip, config?.local_ips)) {
    return {
      local: true,
      country: "",
      city: ""
    }
  }

  try {
    const reader = _geoip_init(config?.db, logger)
    if (!reader) {
      return { country: "", city: "" }
    }
    const resp = reader.city(ip)
    return {
      country: resp?.country?.isoCode || "",
      city: resp?.city?.names?.en || ""
    }
  } catch (_) {
    logger.debug?.(`[geoip] IP ${ip} not found in GeoIP database`)
  }

  return {
    country: "",
    city: ""
  }
}
