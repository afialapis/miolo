const SQL_COLUMN_RE = /^[a-zA-Z_][a-zA-Z0-9_]*(\.[a-zA-Z_][a-zA-Z0-9_]*)?$/

const ALLOWED_OPS = new Set([
  "=",
  "!=",
  "<>",
  "<",
  "<=",
  ">",
  ">=",
  "LIKE",
  "ILIKE",
  "NOT LIKE",
  "NOT ILIKE",
  "~",
  "~*",
  "!~",
  "!~*"
])

/**
 * Escape LIKE/ILIKE wildcard characters (%, _, \) so user input is matched literally.
 * @param {string} value
 * @returns {string}
 */
export function miolo_escape_ilike(value) {
  return String(value).replace(/[\\%_]/g, "\\$&")
}

function _validate_column(identifier, label = "column") {
  if (typeof identifier !== "string" || !SQL_COLUMN_RE.test(identifier)) {
    throw new Error(`[miolo_db_make_filter] Invalid SQL ${label}: ${JSON.stringify(identifier)}`)
  }
  return identifier
}

function _validate_op(op) {
  if (typeof op !== "string") {
    throw new Error(`[miolo_db_make_filter] Invalid SQL operator: ${JSON.stringify(op)}`)
  }
  const normalized = op.trim().toUpperCase()
  if (!ALLOWED_OPS.has(normalized)) {
    throw new Error(`[miolo_db_make_filter] Disallowed SQL operator: ${JSON.stringify(op)}`)
  }
  return normalized
}

function _format_coalesce_default(val) {
  if (val === true) return "TRUE"
  if (val === false) return "FALSE"
  if (typeof val === "number" && Number.isFinite(val)) return String(val)
  if (typeof val === "string" && /^'[a-zA-Z0-9 _.:-]*'$/.test(val)) return val
  throw new Error(`[miolo_db_make_filter] Invalid coalesce default value: ${JSON.stringify(val)}`)
}

/**
 * Build a parameterized SQL WHERE clause safely from an object filter.
 *
 * Security invariants:
 *   - `options.fields` (non-empty allowlist of column names) is REQUIRED.
 *   - Column names and aliases are validated against strict SQL identifier syntax.
 *   - Operators are validated against `ALLOWED_OPS`.
 *   - Set `contains: true` on a modifier for safe case-insensitive substring matching (`ILIKE` with escaped wildcards).
 *
 * @param {Object} filter - e.g. { id: 10, description: "milk", done: false }
 * @param {Object} [modifiers={}] - Per-field modifiers: `{ alias, coalesce, op, contains }`
 * @param {Object} options - `{ fields: string[], startWithWhere?: boolean }`
 * @returns {[string, any[]]} `[whereClause, values]`
 */
export function miolo_db_make_filter(filter, modifiers = {}, options = {}) {
  if (!Array.isArray(options?.fields) || options.fields.length === 0) {
    throw new Error(
      "[miolo_db_make_filter] options.fields allowlist is required to prevent SQL injection"
    )
  }

  const allowedFields = new Set(options.fields.map((f) => _validate_column(f, "field")))

  let where = ""
  const values = []
  let clauseCount = 0

  if (filter && typeof filter === "object") {
    const startWithWhere = options?.startWithWhere !== false

    for (const field_name of Object.keys(filter)) {
      if (!allowedFields.has(field_name)) {
        continue
      }

      const raw_value = filter[field_name]
      if (raw_value === undefined || raw_value === null) {
        continue
      }

      const mod = modifiers?.[field_name] || {}
      const prefix = clauseCount === 0 && startWithWhere ? " WHERE " : " AND "

      const alias = _validate_column(mod.alias || field_name, "alias")
      let filter_name = alias
      if (mod.coalesce !== undefined) {
        const def_value = _format_coalesce_default(mod.coalesce)
        filter_name = `COALESCE(${alias}, ${def_value})`
      }

      let qfilter = ""

      if (mod.contains === true) {
        if (typeof raw_value === "object") {
          throw new Error(
            `[miolo_db_make_filter] Non-scalar value not allowed for contains filter on ${field_name}`
          )
        }
        qfilter = `ILIKE $${values.length + 1} ESCAPE '\\'`
        values.push(`%${miolo_escape_ilike(raw_value)}%`)
      } else if (Array.isArray(raw_value)) {
        const op = mod.op ? _validate_op(mod.op) : "="
        if (op === "=") {
          if (raw_value.length === 0) {
            qfilter = "IS NULL AND 1 = 0"
          } else {
            qfilter = `IN ($${values.length + 1}:csv)`
            values.push(raw_value)
          }
        } else if (op === "!=" || op === "<>") {
          if (raw_value.length === 0) {
            qfilter = `IS NOT DISTINCT FROM ${filter_name}`
          } else {
            qfilter = `NOT IN ($${values.length + 1}:csv)`
            values.push(raw_value)
          }
        } else {
          throw new Error(
            `[miolo_db_make_filter] Array value is not supported with operator ${JSON.stringify(op)} on ${field_name}`
          )
        }
      } else {
        const value =
          !mod.op && raw_value === "true"
            ? true
            : !mod.op && raw_value === "false"
              ? false
              : raw_value

        if (typeof value === "boolean") {
          qfilter = `IS ${value === true ? "TRUE" : "FALSE"}`
        } else {
          const op = mod.op ? _validate_op(mod.op) : "="
          qfilter = `${op} $${values.length + 1}`
          values.push(value)
        }
      }

      where += `${prefix}${filter_name} ${qfilter}`
      clauseCount += 1
    }
  }

  return [where, values]
}
