import { cacheiro } from "cacheiro"
import { miolo_cacher_options_for_custom, miolo_cacher_options_for_fly } from "./options.mjs"

let _glob_cache_mother
const _local_cache_instances = new Map()

const _get_cache_mother = async (config, logger) => {
  if (_glob_cache_mother === undefined) {
    const default_type = config?.cache?.default?.type || process.env.MIOLO_CACHE_TYPE || "combined"
    const mother_type =
      config?.cache?.mother?.type || (default_type === "combined" ? "redis" : default_type)

    const default_options = miolo_cacher_options_for_fly(
      config,
      {
        namespace: "miolo-cache-mother",
        ...config?.cache?.mother,
        type: mother_type
      },
      logger
    )

    _glob_cache_mother = await cacheiro(default_options)
  }
  return _glob_cache_mother
}

const _is_dangerous_key = (k) => k === "__proto__" || k === "constructor" || k === "prototype"

const _parse_version = (raw) => {
  if (raw === undefined || raw === null || raw === "") {
    return undefined
  }
  const num = Number(raw)
  return Number.isNaN(num) ? raw : num
}

const _get_keys_by_prefix = async (cache_mother, prefix) => {
  if (cache_mother.name === "memory") {
    const allKeys = (await cache_mother.getKeys("*")) || []
    return allKeys.filter((k) => k.startsWith(prefix))
  }
  const foundKeys = (await cache_mother.getKeys(`${prefix}*`)) || []
  return foundKeys.filter((k) => k.startsWith(prefix))
}

export function init_context_cache(config, logger) {
  const custom_options = miolo_cacher_options_for_custom(config, logger)

  const _init_cache_instance = async (name) => {
    const cache_mother = await _get_cache_mother(config, logger)

    const cache_instance = await cacheiro(custom_options?.[name] || {})
    await cache_mother.setItem(name, "1")
    _local_cache_instances.set(name, cache_instance)
    return cache_instance
  }

  const init = async () => {
    await _get_cache_mother(config, logger)
  }

  const get_cache = async (name) => {
    if (_local_cache_instances.has(name)) {
      return _local_cache_instances.get(name)
    }

    const cache_mother = await _get_cache_mother(config, logger)

    const exists_in_mother = await cache_mother.getItem(name)
    if (exists_in_mother) {
      const cache_instance = await cacheiro(custom_options?.[name] || {})
      _local_cache_instances.set(name, cache_instance)
      return cache_instance
    }

    return await _init_cache_instance(name)
  }

  const get_cache_names = async (pattern = "*") => {
    const cache_mother = await _get_cache_mother(config, logger)

    return await cache_mother.getKeys(pattern)
  }

  const drop_cache = async (name, clean = true) => {
    if (clean) {
      const cache = await get_cache(name)
      if (cache) {
        try {
          await cache.close()
        } catch (error) {
          logger.warn(error)
        }
      }
    }
    _local_cache_instances.delete(name)

    const cache_mother = await _get_cache_mother(config, logger)
    await cache_mother.unsetItem(name)
  }

  const close = async (clean = true) => {
    const cache_mother = await _get_cache_mother(config, logger)

    if (clean) {
      for (const cache of _local_cache_instances.values()) {
        try {
          await cache.close()
        } catch (error) {
          logger.warn(error)
        }
      }
    }
    _local_cache_instances.clear()

    await cache_mother.close()
    _glob_cache_mother = undefined
  }

  const set_cache_version = async (name, key, version = Date.now()) => {
    const cache_mother = await _get_cache_mother(config, logger)
    await cache_mother.setItem(`versions:${name}:${key}`, version)
  }

  const get_cache_version = async (name, key) => {
    const cache_mother = await _get_cache_mother(config, logger)
    const raw = await cache_mother.getItem(`versions:${name}:${key}`)
    return _parse_version(raw)
  }

  const get_cache_versions = async (name = undefined, keys = undefined) => {
    const cache_mother = await _get_cache_mother(config, logger)

    // Case A: explicit namespace and keys list (O(keys.length), no getKeys scan)
    if (name !== undefined && Array.isArray(keys)) {
      if (keys.length === 0) {
        return {}
      }
      const entries = await Promise.all(
        keys.map(async (k) => [
          k,
          _parse_version(await cache_mother.getItem(`versions:${name}:${k}`))
        ])
      )
      const versions = {}
      for (const [k, version] of entries) {
        if (version !== undefined && !_is_dangerous_key(k)) {
          versions[k] = version
        }
      }
      return versions
    }

    // Case B: explicit namespace without keys
    if (name !== undefined) {
      const prefix = `versions:${name}:`
      const foundKeys = await _get_keys_by_prefix(cache_mother, prefix)
      const entries = await Promise.all(
        foundKeys.map(async (fullKey) => [
          fullKey.slice(prefix.length),
          _parse_version(await cache_mother.getItem(fullKey))
        ])
      )
      const versions = {}
      for (const [itemKey, version] of entries) {
        if (version !== undefined && !_is_dangerous_key(itemKey)) {
          versions[itemKey] = version
        }
      }
      return versions
    }

    // Case C: legacy no-args (returns { [ns]: { [item]: version } })
    const foundKeys = await _get_keys_by_prefix(cache_mother, "versions:")
    const entries = await Promise.all(
      foundKeys.map(async (fullKey) => [
        fullKey,
        _parse_version(await cache_mother.getItem(fullKey))
      ])
    )
    const versions = {}
    for (const [fullKey, version] of entries) {
      if (version === undefined) {
        continue
      }
      const first = fullKey.indexOf(":")
      const second = fullKey.indexOf(":", first + 1)
      if (first !== -1 && second !== -1) {
        const ns = fullKey.slice(first + 1, second)
        const item = fullKey.slice(second + 1)
        if (_is_dangerous_key(ns) || _is_dangerous_key(item)) {
          continue
        }
        if (!Object.hasOwn(versions, ns)) {
          versions[ns] = {}
        }
        versions[ns][item] = version
      }
    }
    return versions
  }

  const _item_get_or_set = async (name, key, callback, parse_read, parse_write, options = {}) => {
    const cache = await get_cache(name)

    if (!cache) {
      logger.warn(`[cache] Cache ${name} is not ready!`)
    }

    if (cache) {
      if (await cache.hasItem(key)) {
        return parse_read(await cache.getItem(key))
      }
    }

    const data = await callback()

    if (cache) {
      await cache.setItem(key, parse_write(data))

      if (options?.version !== false) {
        await set_cache_version(name, key)
      }
    }

    return data
  }

  const item_get_or_set = async (name, key, callback, options = {}) => {
    return await _item_get_or_set(
      name,
      key,
      callback,
      (data) => data,
      (data) => data,
      options
    )
  }

  const item_get_or_set_json = async (name, key, callback, options = {}) => {
    return await _item_get_or_set(name, key, callback, JSON.parse, JSON.stringify, options)
  }

  const item_unset = async (name, key, options = {}) => {
    const cache = await get_cache(name)

    if (!cache) {
      logger.warn(`[cache] Cache ${name} is not ready!`)
      return
    }

    await cache.unsetItem(key)
    if (options?.version !== false) {
      await set_cache_version(name, key)
    }
  }

  const items_unset = async (name, keys, options = {}) => {
    if (!Array.isArray(keys) || keys.length === 0) {
      return
    }
    await Promise.all(keys.map((k) => item_unset(name, k, options)))
  }

  const cache_ctx = {
    init,
    get_cache,
    get_cache_names,
    set_cache_version,
    get_cache_version,
    get_cache_versions,
    drop_cache,
    close,
    item_get_or_set,
    item_get_or_set_json,
    item_unset,
    items_unset
  }

  return cache_ctx
}
