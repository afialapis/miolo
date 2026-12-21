const INT_RE = /^[+-]?\d+$/

function _parseError(message) {
  const err = new Error(message)
  err.status = 400
  err.expose = true
  return err
}

export default class Parser {
  parse_value_str(v, required = false, def = undefined) {
    if (
      v === null ||
      v === undefined ||
      (typeof v !== "string" && typeof v !== "number" && typeof v !== "boolean")
    ) {
      if (required) {
        throw _parseError(`Wrong str value passed: ${typeof v}`)
      }
      return def
    }

    return String(v)
  }

  parse_field_str(fields, name, required = false, def = undefined) {
    if (!fields || typeof fields !== "object" || !Object.hasOwn(fields, name)) {
      if (required) {
        throw _parseError(`Expected str value not passed for ${name}`)
      }
      return def
    }
    try {
      return this.parse_value_str(fields[name], required, def)
    } catch (e) {
      throw _parseError(`parse_field_str() Error for ${name}: ${e?.message || e}`)
    }
  }

  parse_value_int(v, required = false, def = undefined) {
    let vi = Number.NaN
    if (typeof v === "number") {
      vi = Number.isInteger(v) ? v : Number.NaN
    } else if (typeof v === "string") {
      const trimmed = v.trim()
      if (INT_RE.test(trimmed)) {
        const parsed = Number(trimmed)
        if (Number.isSafeInteger(parsed)) {
          vi = parsed
        }
      }
    }

    if (Number.isNaN(vi)) {
      if (required) {
        throw _parseError(`Wrong int value passed: ${v}`)
      }
      return def
    }

    return vi
  }

  parse_field_int(fields, name, required = false, def = undefined) {
    if (!fields || typeof fields !== "object" || !Object.hasOwn(fields, name)) {
      if (required) {
        throw _parseError(`Expected int value not passed for ${name}`)
      }
      return def
    }
    try {
      return this.parse_value_int(fields[name], required, def)
    } catch (e) {
      throw _parseError(`parse_field_int() Error for ${name}: ${e?.message || e}`)
    }
  }

  parse_value_float(v, required = false, def = undefined) {
    let vf = Number.NaN
    if (typeof v === "number") {
      vf = Number.isFinite(v) ? v : Number.NaN
    } else if (typeof v === "string") {
      const trimmed = v.trim()
      if (trimmed.length > 0) {
        const parsed = Number(trimmed)
        if (Number.isFinite(parsed)) {
          vf = parsed
        }
      }
    }

    if (Number.isNaN(vf)) {
      if (required) {
        throw _parseError(`Wrong float value passed: ${v}`)
      }
      return def
    }

    return vf
  }

  parse_field_float(fields, name, required = false, def = undefined) {
    if (!fields || typeof fields !== "object" || !Object.hasOwn(fields, name)) {
      if (required) {
        throw _parseError(`Expected float value not passed for ${name}`)
      }
      return def
    }
    try {
      return this.parse_value_float(fields[name], required, def)
    } catch (e) {
      throw _parseError(`parse_field_float() Error for ${name}: ${e?.message || e}`)
    }
  }

  parse_value_bool(v, required = false, def = undefined) {
    if (v === true || v === "true" || v === "True" || v === 1 || v === "1") {
      return true
    }
    if (v === false || v === "false" || v === "False" || v === 0 || v === "0") {
      return false
    }
    if (required) {
      throw _parseError(`Wrong bool value passed: ${v}`)
    }

    return def
  }

  parse_field_bool(fields, name, required = false, def = undefined) {
    if (!fields || typeof fields !== "object" || !Object.hasOwn(fields, name)) {
      if (required) {
        throw _parseError(`Expected bool value not passed for ${name}`)
      }
      return def
    }
    try {
      return this.parse_value_bool(fields[name], required, def)
    } catch (e) {
      throw _parseError(`parse_field_bool() Error for ${name}: ${e?.message || e}`)
    }
  }

  parse_value_obj(v, required = false, def = undefined) {
    if (v === null || v === undefined || typeof v !== "object" || Array.isArray(v)) {
      if (required) {
        throw _parseError(`Wrong obj value passed: ${typeof v}`)
      }
      return def
    }
    if (Object.keys(v).length === 0) {
      if (required) {
        throw _parseError("Empty obj value passed")
      }
      return def
    }

    return v
  }

  parse_field_obj(fields, name, required = false, def = undefined) {
    if (!fields || typeof fields !== "object" || !Object.hasOwn(fields, name)) {
      if (required) {
        throw _parseError(`Expected obj value not passed for ${name}`)
      }
      return def
    }
    try {
      return this.parse_value_obj(fields[name], required, def)
    } catch (e) {
      throw _parseError(`parse_field_obj() Error for ${name}: ${e?.message || e}`)
    }
  }
}
