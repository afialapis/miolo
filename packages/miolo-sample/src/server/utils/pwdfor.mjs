import { miolo_crypt } from "miolo"

async function _pwd_for() {
  const args = process.argv.slice(2)
  const pwd = args[0]

  if (!pwd) {
    console.error("Usage: node pwdfor.mjs <password>")
    process.exit(1)
  }

  const cpwd = await miolo_crypt.hashPassword(pwd)
  console.log(cpwd)
}

_pwd_for()
