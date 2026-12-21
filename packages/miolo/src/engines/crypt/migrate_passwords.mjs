/**
 * Standalone password hash migration script for Miolo projects (legacy HMAC-SHA512 -> scrypt).
 *
 * Run manually from any Miolo project root:
 *   node node_modules/miolo/src/engines/crypt/migrate_passwords.mjs --status
 *   node node_modules/miolo/src/engines/crypt/migrate_passwords.mjs --wrap [--dry-run]
 *   node node_modules/miolo/src/engines/crypt/migrate_passwords.mjs --invalidate-legacy --confirm [--dry-run]
 *
 * Optional flags:
 *   --table=account       Table name (default: account)
 *   --id-col=id           Primary key column (default: id)
 *   --pwd-col=password    Password column (default: password)
 */

import { miolo_db_connection_pg, miolo_db_drop_connections } from "../../db-conn.mjs"
import { miolo_crypt } from "./index.mjs"

const { isRawLegacySha512Hash, isScryptHash, isWrappedLegacyHash, wrapLegacyHash } = miolo_crypt

const SQL_IDENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/

function parseArgs(argv) {
  const opts = {
    mode: "status",
    help: false,
    dryRun: false,
    confirm: false,
    table: "account",
    idCol: "id",
    pwdCol: "password"
  }

  for (const arg of argv) {
    if (arg === "--status") opts.mode = "status"
    else if (arg === "--wrap") opts.mode = "wrap"
    else if (arg === "--invalidate-legacy") opts.mode = "invalidate"
    else if (arg === "--dry-run") opts.dryRun = true
    else if (arg === "--confirm") opts.confirm = true
    else if (arg === "--help" || arg === "-h") opts.help = true
    else if (arg.startsWith("--table=")) opts.table = arg.slice(8)
    else if (arg.startsWith("--id-col=")) opts.idCol = arg.slice(9)
    else if (arg.startsWith("--pwd-col=")) opts.pwdCol = arg.slice(10)
    else throw new Error(`Unknown argument: ${arg} (use --help for usage)`)
  }

  for (const [label, val] of [
    ["table", opts.table],
    ["id-col", opts.idCol],
    ["pwd-col", opts.pwdCol]
  ]) {
    if (!SQL_IDENT_RE.test(val)) {
      throw new Error(`Invalid SQL identifier for --${label}: ${val}`)
    }
  }

  return opts
}

function classifyRows(rows, pwdCol) {
  const stats = {
    total: rows.length,
    scrypt: [],
    wrappedLegacy: [],
    rawLegacy: [],
    empty: [],
    unknown: []
  }

  for (const row of rows) {
    const hash = row[pwdCol]
    if (hash === null || hash === undefined || hash === "") {
      stats.empty.push(row)
    } else if (isScryptHash(hash)) {
      stats.scrypt.push(row)
    } else if (isWrappedLegacyHash(hash)) {
      stats.wrappedLegacy.push(row)
    } else if (isRawLegacySha512Hash(hash)) {
      stats.rawLegacy.push(row)
    } else {
      stats.unknown.push(row)
    }
  }

  return stats
}

function printSummary(stats) {
  const stillNeedsSalt = stats.rawLegacy.length + stats.wrappedLegacy.length
  console.log("\n=== Password Hash Migration Status ===")
  console.log(`Total accounts           : ${stats.total}`)
  console.log(`Pure scrypt (migrated)   : ${stats.scrypt.length}`)
  console.log(`Wrapped scrypt-sha512    : ${stats.wrappedLegacy.length}`)
  console.log(`Raw legacy HMAC-SHA512   : ${stats.rawLegacy.length}`)
  console.log(`Empty/NULL (e.g. OAuth)  : ${stats.empty.length}`)
  if (stats.unknown.length > 0) {
    console.log(`Unknown format           : ${stats.unknown.length}`)
  }
  console.log("--------------------------------------")
  if (stillNeedsSalt === 0) {
    console.log(
      "READY: 0 accounts depend on MIOLO_SESSION_SALT. You can safely remove it from .env."
    )
  } else {
    console.log(
      `PENDING: ${stillNeedsSalt} account(s) still depend on MIOLO_SESSION_SALT (until they log in or you run --invalidate-legacy).`
    )
  }
  console.log("")
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))

  if (opts.help) {
    console.log(
      "Usage: node node_modules/miolo/src/engines/crypt/migrate_passwords.mjs [--status | --wrap | --invalidate-legacy --confirm] [--dry-run] [--table=account] [--id-col=id] [--pwd-col=password]"
    )
    return
  }

  const makeMinimalConfig = () => ({
    log: {
      level: "error",
      console: { enabled: true, level: "error" },
      file: { enabled: false },
      mail: { enabled: false }
    }
  })

  const conn = await miolo_db_connection_pg(makeMinimalConfig, { cache: false })

  try {
    const selectSql = `SELECT "${opts.idCol}", "${opts.pwdCol}" FROM "${opts.table}" ORDER BY "${opts.idCol}" ASC`
    const rows = await conn.select(selectSql, [], { cache: false })
    const stats = classifyRows(rows, opts.pwdCol)

    printSummary(stats)

    if (opts.mode === "status") {
      return
    }

    if (opts.mode === "wrap") {
      if (stats.rawLegacy.length === 0) {
        console.log("No raw legacy HMAC-SHA512 hashes to wrap.")
        return
      }

      console.log(
        `${opts.dryRun ? "[DRY-RUN] Would wrap" : "Wrapping"} ${stats.rawLegacy.length} raw legacy hash(es) into scrypt-sha512...`
      )

      // Compare-and-swap on old hash so concurrent logins/resets are never overwritten
      const updateSql = `UPDATE "${opts.table}" SET "${opts.pwdCol}" = $1 WHERE "${opts.idCol}" = $2 AND "${opts.pwdCol}" = $3`
      let updated = 0

      for (const row of stats.rawLegacy) {
        const id = row[opts.idCol]
        const prevHash = row[opts.pwdCol]
        const wrapped = await wrapLegacyHash(prevHash)
        if (!opts.dryRun) {
          await conn.execute(updateSql, [wrapped, id, prevHash])
        }
        updated += 1
      }

      console.log(
        `${opts.dryRun ? "[DRY-RUN] Simulated" : "Done!"} Wrapped ${updated} account(s). Keep MIOLO_SESSION_SALT until remaining users log in (or run --invalidate-legacy).`
      )
      return
    }

    if (opts.mode === "invalidate") {
      const targets = [...stats.rawLegacy, ...stats.wrappedLegacy]
      if (targets.length === 0) {
        console.log("No legacy or wrapped accounts left to invalidate.")
        return
      }

      if (!opts.confirm && !opts.dryRun) {
        console.error(
          `Refusing to invalidate ${targets.length} account(s) without --confirm (use --dry-run to preview).`
        )
        process.exitCode = 1
        return
      }

      console.log(
        `${opts.dryRun ? "[DRY-RUN] Would invalidate" : "Invalidating"} password for ${targets.length} unmigrated account(s)...`
      )

      // Compare-and-swap on old hash so accounts migrated concurrently are not wiped
      const updateSql = `UPDATE "${opts.table}" SET "${opts.pwdCol}" = NULL WHERE "${opts.idCol}" = $1 AND "${opts.pwdCol}" = $2`
      for (const row of targets) {
        const id = row[opts.idCol]
        const prevHash = row[opts.pwdCol]
        if (!opts.dryRun) {
          await conn.execute(updateSql, [id, prevHash])
        }
      }

      console.log(
        `${opts.dryRun ? "[DRY-RUN] Simulated" : "Done!"} Invalidated ${targets.length} account(s). You can now remove MIOLO_SESSION_SALT from .env.`
      )
    }
  } finally {
    await miolo_db_drop_connections()
  }
}

main().catch((err) => {
  console.error("[migrate_passwords] Fatal error:", err)
  process.exit(1)
})
