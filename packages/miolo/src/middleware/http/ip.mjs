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
      // When app.maxIpsCount > 0, Koa already sliced ctx.ips to the rightmost trusted hops,
      // so ctx.ips[0] is the real client IP appended by the outermost trusted proxy.
      // When app.maxIpsCount is 0/unset, reading from the right avoids client-supplied
      // leftmost X-Forwarded-For spoofing.
      const maxHops = Number.isInteger(ctx.app.maxIpsCount) ? ctx.app.maxIpsCount : 0
      if (maxHops > 0) {
        for (const candidate of ctx.ips) {
          const normalized = normalize_ip(candidate)
          if (normalized) {
            return normalized
          }
        }
      } else {
        for (let i = ctx.ips.length - 1; i >= 0; i--) {
          const normalized = normalize_ip(ctx.ips[i])
          if (normalized) {
            return normalized
          }
        }
      }
    }

    if (ctx.app.trustXRealIp === true) {
      const xRealIp = normalize_ip(ctx.headers?.["x-real-ip"])
      if (xRealIp) {
        return xRealIp
      }
    }
  }

  return normalize_ip(ctx?.ip) || normalize_ip(ctx?.req?.socket?.remoteAddress) || "127.0.0.1"
}
