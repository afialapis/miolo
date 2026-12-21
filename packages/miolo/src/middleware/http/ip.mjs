import { isIP } from "node:net"

export function normalize_ip(raw) {
  if (typeof raw !== "string") {
    return undefined
  }
  let ip = raw.trim()
  if (ip === "::1" || ip === "0:0:0:0:0:0:0:1") {
    return "127.0.0.1"
  }
  if (ip.startsWith("::ffff:")) {
    ip = ip.slice(7)
  }
  return isIP(ip) ? ip : undefined
}

export function get_client_ip(ctx) {
  if (ctx?.app?.proxy === true) {
    if (Array.isArray(ctx.ips) && ctx.ips.length > 0) {
      for (const candidate of ctx.ips) {
        const normalized = normalize_ip(candidate)
        if (normalized) {
          return normalized
        }
      }
    }
    const xRealIp = normalize_ip(ctx.headers?.["x-real-ip"])
    if (xRealIp) {
      return xRealIp
    }
  }

  return normalize_ip(ctx?.ip) || normalize_ip(ctx?.req?.socket?.remoteAddress) || "127.0.0.1"
}
