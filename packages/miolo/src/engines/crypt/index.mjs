import crypto from "node:crypto"
import { promisify } from "node:util"

const scryptAsync = promisify(crypto.scrypt)

const SCRYPT_PREFIX = "scrypt"
const SCRYPT_LEGACY_PREFIX = "scrypt-sha512"
// OWASP recommended baseline: N=2^15 (32 MiB), r=8, p=1
const SCRYPT_N = 32768
const SCRYPT_R = 8
const SCRYPT_P = 1
const SCRYPT_KEYLEN = 64
const SCRYPT_SALT_BYTES = 16
const SCRYPT_MAX_MEM_CAP = 256 * 1024 * 1024 // 256 MiB ceiling for verification DoS protection
const HEX_RE = /^[0-9a-f]+$/i
const LEGACY_SHA512_RE = /^[0-9a-f]{128}$/i

const PASSWORD_LENGTH = 18
const LOWERCASE_ALPHABET = "abcdefghijklmnopqrstuvwxyz" // 26 chars
const UPPERCASE_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ" // 26 chars
const NUMBERS = "0123456789" // 10 chars
const SYMBOLS = ",./<>?;'\":[]\\|}{=-_+`~!@#$%^&*()" // 32 chars
const ALPHANUMERIC_CHARS = LOWERCASE_ALPHABET + UPPERCASE_ALPHABET + NUMBERS // 62 chars
const ALL_CHARS = ALPHANUMERIC_CHARS + SYMBOLS // 94 chars

function _timingSafeHexEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") {
    return false
  }
  const bufA = Buffer.from(a.toLowerCase(), "utf8")
  const bufB = Buffer.from(b.toLowerCase(), "utf8")
  if (bufA.length !== bufB.length) {
    return false
  }
  return crypto.timingSafeEqual(bufA, bufB)
}

function _isPowerOfTwo(n) {
  return Number.isInteger(n) && n >= 2 && (n & (n - 1)) === 0
}

function isScryptHash(storedHash) {
  return typeof storedHash === "string" && storedHash.startsWith(`${SCRYPT_PREFIX}$`)
}

function isWrappedLegacyHash(storedHash) {
  return typeof storedHash === "string" && storedHash.startsWith(`${SCRYPT_LEGACY_PREFIX}$`)
}

function isRawLegacySha512Hash(storedHash) {
  return typeof storedHash === "string" && LEGACY_SHA512_RE.test(storedHash)
}

/**
 * Legacy HMAC-SHA512 hash (kept only for transparent verification/migration of existing DB hashes).
 * @deprecated Use hashPassword() / verifyPassword() instead.
 */
function sha512(str, salt) {
  return crypto.createHmac("sha512", salt).update(str).digest("hex")
}

/**
 * Compute a hex-encoded SHA-256 digest (e.g. for hashing single-use reset tokens before storage).
 * @param {string} str
 * @returns {string}
 */
function sha256(str) {
  return crypto.createHash("sha256").update(str).digest("hex")
}

/**
 * Generate a cryptographically random hex token.
 * @param {number} [bytes=32]
 * @returns {string}
 */
function generateToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString("hex")
}

async function _scryptFormat(prefix, input) {
  const salt = crypto.randomBytes(SCRYPT_SALT_BYTES).toString("hex")
  const maxmem = Math.max(64 * 1024 * 1024, 256 * SCRYPT_N * SCRYPT_R)
  const derived = await scryptAsync(input, salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem
  })
  return `${prefix}$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt}$${derived.toString("hex")}`
}

async function _verifyScryptParts(input, storedHash) {
  const parts = storedHash.split("$")
  if (parts.length !== 6) {
    return { valid: false, needsRehash: false }
  }
  const [, nStr, rStr, pStr, salt, expectedHex] = parts
  const N = Number(nStr)
  const r = Number(rStr)
  const p = Number(pStr)
  if (
    !_isPowerOfTwo(N) ||
    N < 1024 ||
    N > 1048576 ||
    !Number.isInteger(r) ||
    r < 1 ||
    r > 64 ||
    !Number.isInteger(p) ||
    p < 1 ||
    p > 16 ||
    !salt ||
    salt.length > 256
  ) {
    return { valid: false, needsRehash: false }
  }
  if (!expectedHex || expectedHex.length % 2 !== 0 || !HEX_RE.test(expectedHex)) {
    return { valid: false, needsRehash: false }
  }
  const keyLen = expectedHex.length / 2
  if (keyLen < 16 || keyLen > 128) {
    return { valid: false, needsRehash: false }
  }

  const requiredMem = 256 * N * r
  if (requiredMem > SCRYPT_MAX_MEM_CAP) {
    return { valid: false, needsRehash: false }
  }
  const maxmem = Math.max(64 * 1024 * 1024, requiredMem)

  try {
    const derived = await scryptAsync(input, salt, keyLen, { N, r, p, maxmem })
    const valid = _timingSafeHexEqual(derived.toString("hex"), expectedHex)
    const needsRehash =
      valid && (N !== SCRYPT_N || r !== SCRYPT_R || p !== SCRYPT_P || keyLen !== SCRYPT_KEYLEN)
    return { valid, needsRehash }
  } catch (_) {
    return { valid: false, needsRehash: false }
  }
}

/**
 * Hash a password using scrypt with a unique per-user random salt.
 * Format: scrypt$<N>$<r>$<p>$<saltHex>$<derivedKeyHex>
 * @param {string} password
 * @returns {Promise<string>}
 */
async function hashPassword(password) {
  if (typeof password !== "string" || password.length === 0) {
    throw new Error("Password must be a non-empty string")
  }
  return await _scryptFormat(SCRYPT_PREFIX, password)
}

/**
 * Offline-harden an existing legacy HMAC-SHA512 hash by wrapping it with scrypt + per-user salt.
 * Format: scrypt-sha512$<N>$<r>$<p>$<saltHex>$<derivedKeyHex>
 * @param {string} legacySha512Hash
 * @returns {Promise<string>}
 */
async function wrapLegacyHash(legacySha512Hash) {
  if (!isRawLegacySha512Hash(legacySha512Hash)) {
    throw new Error("Input is not a valid 128-hex legacy SHA-512 hash")
  }
  return await _scryptFormat(SCRYPT_LEGACY_PREFIX, legacySha512Hash.toLowerCase())
}

/**
 * Verify a password against a stored hash.
 * Supports:
 *   1. Pure `scrypt$...` (no legacySalt needed)
 *   2. Offline-wrapped `scrypt-sha512$...` (upgrades to pure `scrypt$` on login)
 *   3. Raw legacy 128-hex HMAC-SHA512 (upgrades to pure `scrypt$` on login)
 * @param {string} password
 * @param {string} storedHash
 * @param {string} [legacySalt]
 * @returns {Promise<{ valid: boolean, needsRehash: boolean }>}
 */
async function verifyPassword(password, storedHash, legacySalt = process.env.MIOLO_SESSION_SALT) {
  if (typeof password !== "string" || typeof storedHash !== "string" || storedHash.length === 0) {
    return { valid: false, needsRehash: false }
  }

  if (isScryptHash(storedHash)) {
    return await _verifyScryptParts(password, storedHash)
  }

  if (isWrappedLegacyHash(storedHash)) {
    if (!legacySalt) {
      return { valid: false, needsRehash: false }
    }
    const innerHash = sha512(password, legacySalt)
    const { valid } = await _verifyScryptParts(innerHash, storedHash)
    return { valid, needsRehash: valid }
  }

  // Raw legacy HMAC-SHA512 fallback for transparent migration on login
  if (!legacySalt) {
    return { valid: false, needsRehash: false }
  }
  const legacyHash = sha512(password, legacySalt)
  const valid = _timingSafeHexEqual(legacyHash, storedHash)
  return { valid, needsRehash: valid }
}

/**
 * Generate an unbiased random password using crypto.randomInt.
 * @param {number} [length=18]
 * @param {string} [alphabet]
 * @returns {string}
 */
function generateRandomPassword(length = PASSWORD_LENGTH, alphabet = ALL_CHARS) {
  let rp = ""

  for (let i = 0; i < length; i++) {
    rp += alphabet[crypto.randomInt(0, alphabet.length)]
  }

  return rp
}

const miolo_crypt = Object.freeze({
  hashPassword,
  verifyPassword,
  wrapLegacyHash,
  isScryptHash,
  isWrappedLegacyHash,
  isRawLegacySha512Hash,
  generateRandomPassword,
  generateToken,
  sha256,
  sha512
})

export {
  generateRandomPassword,
  generateToken,
  hashPassword,
  isRawLegacySha512Hash,
  isScryptHash,
  isWrappedLegacyHash,
  miolo_crypt,
  sha256,
  sha512,
  verifyPassword,
  wrapLegacyHash
}
