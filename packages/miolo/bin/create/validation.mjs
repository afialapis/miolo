/**
 * Validation helper functions for create command
 */

/**
 * Validates app name (alphanumeric + hyphens/underscores)
 */
export function validateAppName(name) {
  if (!name) {
    throw new Error("App name is required")
  }
  if (!/^[a-z0-9-_]+$/i.test(name)) {
    throw new Error("App name must contain only alphanumeric characters, hyphens, and underscores")
  }
  return true
}

/**
 * Validates auth method
 */
export function validateAuthType(authType) {
  const validAuthTypes = ["passport", "basic", "guest"]
  if (!validAuthTypes.includes(authType)) {
    throw new Error(`Invalid auth type: ${authType}. Valid options: ${validAuthTypes.join(", ")}`)
  }
  return true
}

/**
 * Validates optional TCP port (integer in 1..65535)
 */
export function validatePort(port) {
  if (port === undefined || port === null || port === "") {
    return true
  }
  const str = String(port).trim()
  if (!/^\d+$/.test(str)) {
    throw new Error(`Invalid port: ${port}. Port must be an integer between 1 and 65535.`)
  }
  const num = Number.parseInt(str, 10)
  if (!Number.isInteger(num) || num < 1 || num > 65535) {
    throw new Error(`Invalid port: ${port}. Port must be an integer between 1 and 65535.`)
  }
  return true
}
