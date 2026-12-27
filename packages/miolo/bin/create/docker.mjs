import fs from "node:fs"
import path from "node:path"

/**
 * Updates docker-compose.yaml, docker-compose.dev.yaml and Dockerfile with custom port
 */
export function updateDockerFiles(destPath, port) {
  const numPort = Number(port)
  const devPort = Number.isFinite(numPort) && numPort > 1000 ? numPort - 1000 : 7001

  // Update docker-compose.yaml
  const dockerComposePath = path.join(destPath, "docker-compose.yaml")
  if (fs.existsSync(dockerComposePath)) {
    let content = fs.readFileSync(dockerComposePath, "utf8")
    // Replace exposed app port (e.g. - "8001") and any port mappings
    content = content.replace(/- "8001"/g, `- "${port}"`)
    content = content.replace(/- "8001:8001"/g, `- "${port}:${port}"`)
    fs.writeFileSync(dockerComposePath, content, "utf8")
  }

  // Update docker-compose.dev.yaml
  const dockerComposeDevPath = path.join(destPath, "docker-compose.dev.yaml")
  if (fs.existsSync(dockerComposeDevPath)) {
    let content = fs.readFileSync(dockerComposeDevPath, "utf8")
    content = content.replace(/MIOLO_PORT:-8001/g, `MIOLO_PORT:-${port}`)
    content = content.replace(/MIOLO_DEV_PORT:-7001/g, `MIOLO_DEV_PORT:-${devPort}`)
    fs.writeFileSync(dockerComposeDevPath, content, "utf8")
  }

  // Update Dockerfile
  const dockerfilePath = path.join(destPath, "Dockerfile")
  if (fs.existsSync(dockerfilePath)) {
    let content = fs.readFileSync(dockerfilePath, "utf8")
    // Replace EXPOSE port
    content = content.replace(/EXPOSE \d+/, `EXPOSE ${port}`)
    fs.writeFileSync(dockerfilePath, content, "utf8")
  }
}
