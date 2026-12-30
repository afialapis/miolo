#!/usr/bin/env node
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const pkgDir = path.resolve(__dirname, "..")
const pkgPath = path.join(pkgDir, "package.json")
const backupPath = path.join(pkgDir, ".package.json.prepack.bak")

const mode = process.argv[2]

if (mode === "prepare") {
  const raw = fs.readFileSync(pkgPath, "utf8")
  const pkg = JSON.parse(raw)
  let changed = false

  for (const section of ["dependencies", "peerDependencies", "optionalDependencies"]) {
    const deps = pkg[section]
    if (!deps) continue
    for (const [name, spec] of Object.entries(deps)) {
      if (typeof spec === "string" && spec.startsWith("file:../")) {
        const targetPkgPath = path.resolve(pkgDir, spec.slice("file:".length), "package.json")
        const targetPkg = JSON.parse(fs.readFileSync(targetPkgPath, "utf8"))
        deps[name] = `^${targetPkg.version}`
        console.log(`[publish-deps] ${name}: ${spec} -> ${deps[name]}`)
        changed = true
      }
    }
  }

  if (changed) {
    fs.writeFileSync(backupPath, raw, "utf8")
    fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, "utf8")
  }
} else if (mode === "restore") {
  if (fs.existsSync(backupPath)) {
    fs.renameSync(backupPath, pkgPath)
    console.log("[publish-deps] Restored original package.json")
  }
} else {
  console.error("Usage: node scripts/publish-deps.mjs <prepare|restore>")
  process.exit(1)
}
