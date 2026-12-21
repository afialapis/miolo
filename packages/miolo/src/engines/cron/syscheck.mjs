import fs from "node:fs/promises"
import os from "node:os"
import { cyan, green, yellow } from "tinguir"

function _toMB(bytes) {
  if (!bytes) return 0
  return bytes / 1000000
}

function _toGB(bytes) {
  if (!bytes) return 0
  return bytes / 1000000000
}

async function _sys_check_and_log(logger) {
  const freeMem = Math.round(_toMB(os.freemem()))
  const totalMem = Math.round(_toMB(os.totalmem()))
  const usedMem = Math.max(0, totalMem - freeMem)
  const perc = totalMem > 0 ? Math.round((usedMem * 100) / totalMem) : 0

  if (perc > 80) {
    logger.warn(
      `[cron][${cyan("SysCheck")}] RAM ${yellow(usedMem)} MB used of ${green(totalMem)} MB (${yellow(perc)} %)`
    )
  } else {
    logger.info(
      `[cron][${cyan("SysCheck")}] RAM ${yellow(usedMem)} MB used of ${green(totalMem)} MB (${yellow(perc)} %)`
    )
  }

  try {
    const stats = await fs.statfs("/")
    const totalBytes = stats.blocks * stats.bsize
    const freeBytes = stats.bavail * stats.bsize
    const usedBytes = Math.max(0, totalBytes - freeBytes)

    const used = Math.round(_toGB(usedBytes))
    const total = Math.round(_toGB(totalBytes))
    const free = Math.round(_toGB(freeBytes))

    if (free < 1) {
      logger.warn(
        `[cron][${cyan("SysCheck")}] DISK ${yellow(used)} GB used of ${green(total)} GB (${yellow(free)} GB free)`
      )
    } else {
      logger.info(
        `[cron][${cyan("SysCheck")}] DISK ${yellow(used)} GB used of ${green(total)} GB (${yellow(free)} GB free)`
      )
    }
  } catch (err) {
    logger.warn(`[cron][${cyan("SysCheck")}] Could not check disk space: ${err?.message || err}`)
  }
}

export function sys_check_config() {
  return {
    name: "SysCheck",
    cronTime: "0,15,30,45 * * * *",
    onTick: async (miolo, _onCompleted) => {
      await _sys_check_and_log(miolo.logger)
    },
    start: true
  }
}
