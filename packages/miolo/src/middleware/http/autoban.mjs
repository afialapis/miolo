import { magenta, yellow } from "tinguir"
import { sanitize_log_str } from "../../engines/logger/redact.mjs"
import { get_client_ip } from "./ip.mjs"

const DEFAULT_MAX_STRIKES = 5
const DEFAULT_WINDOW_MS = 10 * 60 * 1000 // 10 minutes
const DEFAULT_BAN_DURATION_MS = 24 * 60 * 60 * 1000 // 24 hours
const DEFAULT_MAX_TRACKED_IPS = 10000
const LOG_THROTTLE_MS = 60 * 1000 // At most 1 rejection warn/min per banned IP

// Benign browser / PWA / ACME paths that must never be flagged as probes
const SAFE_BROWSER_PATH_RE =
  /^\/(favicon\.ico|robots\.txt|manifest\.(json|webmanifest)|sw\.js|sitemap\.xml|apple-touch-icon[^/]*\.png|\.well-known\/acme-challenge\/.*)$/i

// High-confidence vulnerability scanner / bot probe extensions
const PROBE_EXTENSION_RE =
  /\.(php\d*|phtml|phar|asp|aspx|ashx|asmx|jsp|jspx|cgi|pl|sql|bak|old|orig|swp|swo|ini|yml|yaml|toml|dist|save|log)$/i

// High-confidence vulnerability scanner / bot probe paths & segments
const PROBE_PATH_PATTERNS = [
  /(^|\/)\.env(\.|$)/i,
  /(^|\/)\.(git|svn|hg|bzr|htaccess|htpasswd|aws|ssh|ds_store|dockerenv)(\/|$)/i,
  /^\/(wp-admin|wp-login|wp-content|wp-includes|wordpress|xmlrpc\.php)(\/|$)/i,
  /^\/(phpmyadmin|pma|myadmin|mysql|adminer|dbadmin)(\/|$)/i,
  /^\/(cgi-bin|scripts|fcgi-bin|boaform|HNAP1|solr|actuator|jmx-console|manager\/html)(\/|$)/i,
  /^\/(vendor\/phpunit|phpunit|debug\/pprof|server-status|server-info|elfinder|fckeditor|ckeditor\/kcfinder)(\/|$)/i,
  /^\/(git\/config|config\.(json|xml|php|yml|yaml|ini|bak|js)|composer\.(json|lock)|package-lock\.json|web\.config|sftp-config\.json|docker-compose\.ya?ml|dockerfile)$/i
]

function _safe_decode_path(rawPath) {
  if (typeof rawPath !== "string") {
    return "/"
  }
  try {
    return decodeURIComponent(rawPath)
  } catch (_) {
    return rawPath
  }
}

export function is_scanner_probe_path(rawPath, extraPatterns = undefined) {
  if (typeof rawPath !== "string" || rawPath.length === 0) {
    return false
  }
  const decoded = _safe_decode_path(rawPath).replace(/\/{2,}/g, "/")
  if (SAFE_BROWSER_PATH_RE.test(decoded)) {
    return false
  }
  if (PROBE_EXTENSION_RE.test(decoded)) {
    return true
  }
  for (const re of PROBE_PATH_PATTERNS) {
    if (re.test(decoded)) {
      return true
    }
  }
  if (Array.isArray(extraPatterns)) {
    for (const pat of extraPatterns) {
      if (pat instanceof RegExp) {
        pat.lastIndex = 0
        if (pat.test(decoded)) {
          return true
        }
      } else if (typeof pat === "string" && pat.length > 0) {
        if (decoded.toLowerCase().startsWith(pat.toLowerCase())) {
          return true
        }
      }
    }
  }
  return false
}

export function create_autoban_manager(config = {}, logger = undefined, whitelistFn = undefined) {
  const enabled = config !== false && config?.enabled !== false
  const maxStrikes =
    Number.isInteger(config?.maxStrikes) && config.maxStrikes > 0
      ? config.maxStrikes
      : DEFAULT_MAX_STRIKES
  const windowMs =
    Number.isInteger(config?.windowMs) && config.windowMs > 0 ? config.windowMs : DEFAULT_WINDOW_MS
  const banDuration =
    Number.isInteger(config?.banDuration) && config.banDuration > 0
      ? config.banDuration
      : DEFAULT_BAN_DURATION_MS
  const maxTrackedIps =
    Number.isInteger(config?.maxTrackedIps) && config.maxTrackedIps > 0
      ? config.maxTrackedIps
      : DEFAULT_MAX_TRACKED_IPS
  const extraProbePatterns = Array.isArray(config?.extraProbePatterns)
    ? config.extraProbePatterns
    : []

  const strikes = new Map() // ip -> { count, resetAt }
  const bans = new Map() // ip -> { until, reason, lastLoggedAt }

  const prune = (now = Date.now()) => {
    for (const [ip, entry] of strikes) {
      if (entry.resetAt <= now) {
        strikes.delete(ip)
      }
    }
    for (const [ip, entry] of bans) {
      if (entry.until <= now) {
        bans.delete(ip)
      }
    }
  }

  if (enabled) {
    const sweepTimer = setInterval(() => prune(), Math.min(windowMs, 10 * 60 * 1000))
    sweepTimer.unref?.()
  }

  const _evictIfFull = (map) => {
    if (map.size >= maxTrackedIps) {
      prune()
      if (map.size >= maxTrackedIps) {
        const oldest = map.keys().next().value
        if (oldest !== undefined) {
          map.delete(oldest)
        }
      }
    }
  }

  const isBanned = (ip) => {
    if (!enabled || !ip) {
      return false
    }
    const entry = bans.get(ip)
    if (!entry) {
      return false
    }
    if (entry.until <= Date.now()) {
      bans.delete(ip)
      return false
    }
    return true
  }

  const shouldLogBanRejection = (ip) => {
    const entry = bans.get(ip)
    if (!entry) {
      return false
    }
    const now = Date.now()
    if (now - entry.lastLoggedAt >= LOG_THROTTLE_MS) {
      entry.lastLoggedAt = now
      return true
    }
    return false
  }

  const recordStrike = async (ctx, reason) => {
    if (!enabled) {
      return { banned: false, strikes: 0 }
    }
    // Never auto-ban authenticated users (e.g. stale PWA client calling an old endpoint)
    if (ctx?.session?.authenticated === true) {
      return { banned: false, strikes: 0 }
    }
    if (typeof whitelistFn === "function" && (await whitelistFn(ctx))) {
      return { banned: false, strikes: 0 }
    }

    const ip = get_client_ip(ctx)
    if (!ip || isBanned(ip)) {
      return { banned: isBanned(ip), strikes: maxStrikes }
    }

    const now = Date.now()
    const safeReason = sanitize_log_str(reason || `${ctx.method} ${ctx.path}`, 200)
    let entry = strikes.get(ip)

    if (!entry || entry.resetAt <= now) {
      _evictIfFull(strikes)
      entry = { count: 1, resetAt: now + windowMs }
      strikes.set(ip, entry)
    } else {
      entry.count += 1
    }

    const log = ctx?.miolo?.logger || logger
    if (entry.count >= maxStrikes) {
      strikes.delete(ip)
      _evictIfFull(bans)
      bans.set(ip, {
        until: now + banDuration,
        reason: safeReason,
        lastLoggedAt: now
      })
      const mins = Math.round(banDuration / 60000)
      log?.warn?.(
        `[ratelimit][autoban] Auto-banned ${magenta(ip)} for ${yellow(`${mins}m`)} after ${maxStrikes} invalid requests (last: ${safeReason})`
      )
      return { banned: true, strikes: entry.count }
    }

    log?.warn?.(
      `[ratelimit][autoban] Strike ${entry.count}/${maxStrikes} for ${magenta(ip)} (${safeReason})`
    )
    return { banned: false, strikes: entry.count }
  }

  const unban = (ip) => {
    strikes.delete(ip)
    return bans.delete(ip)
  }

  const getBannedIps = () => {
    prune()
    return Array.from(bans.entries()).map(([ip, info]) => ({
      ip,
      until: info.until,
      reason: info.reason
    }))
  }

  return {
    enabled,
    maxStrikes,
    windowMs,
    banDuration,
    extraProbePatterns,
    isBanned,
    shouldLogBanRejection,
    recordStrike,
    unban,
    getBannedIps
  }
}
