import { miolo_bundle } from "./bundle.mjs"
import { miolo_fix_prod_build } from "./fix.mjs"
import { miolo_build_options_for_server } from "./options.mjs"

async function _miolo_build_server(
  appName,
  pkgPath,
  srvEntry,
  srvDest,
  srvName,
  srvExt,
  watch = false
) {
  const [esmnInputOptions, esmnOutputs, outputFile] = await miolo_build_options_for_server(
    appName,
    pkgPath,
    srvEntry,
    srvDest,
    srvName,
    srvExt
  )
  await miolo_bundle(appName, pkgPath, esmnInputOptions, esmnOutputs, watch)
  await miolo_fix_prod_build(appName, outputFile)
}

export async function miolo_build_server(
  appName,
  pkgPath,
  _config,
  srvEntry,
  srvDest,
  srvName,
  srvExt
) {
  await _miolo_build_server(appName, pkgPath, srvEntry, srvDest, srvName, srvExt, false)
}
