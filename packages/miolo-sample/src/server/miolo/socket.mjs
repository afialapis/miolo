import { COMMON_CACHE_NS } from "./cache/ns.mjs"

export default {
  enabled: true,
  userRooms: true,
  namespaces: [
    {
      name: "todos-update",
      listener: async (_ctx, data) => {
        console.log("TODOS UPDATED!!!")
        console.log(data)
      }
    },
    {
      name: "ping",
      listener: async (_ctx, data) => {
        console.log("PING!!!")
        console.log(data)
      }
    }
  ],
  ssr: {
    enabled: true,
    namespace: COMMON_CACHE_NS
  }
}
