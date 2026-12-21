import { miolo_crypt } from "miolo"

async function beforeInsertUser(_conn, params, options) {
  const raw_pwd = params?.password
  if (raw_pwd && !miolo_crypt.isScryptHash(raw_pwd)) {
    params.password = await miolo_crypt.hashPassword(raw_pwd)
  }

  return [params, options, true]
}

export { beforeInsertUser }
