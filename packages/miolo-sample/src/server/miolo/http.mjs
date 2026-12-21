import path from "node:path"

const root = (dir) => path.resolve(process.cwd(), dir)

export default {
  static: {
    favicon: root("src/static/img/favicon.ico"),
    folders: {
      "/build/cli": root("build/cli"),
      "/static": root("src/static"),
      "/": root("src/static/public")
    }
  }
}
