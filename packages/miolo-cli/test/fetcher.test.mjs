import assert from "node:assert/strict"
import test from "node:test"
import { Fetcher } from "../src/fetcher/fetcher.mjs"

test("Fetcher security fixes (OTHER-02 & 401 handler)", async (suite) => {
  await suite.test(
    "per-call http_auth does not persist on Fetcher instance across requests",
    async (t) => {
      const seenHeaders = []
      const prevFetch = globalThis.fetch
      globalThis.fetch = async (_url, req) => {
        seenHeaders.push(req.headers)
        return new Response(JSON.stringify({ ok: true, data: 1 }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      t.after(() => {
        globalThis.fetch = prevFetch
      })

      const fetcher = new Fetcher({ hostname: "localhost", port: 8001, force_hostname: true })

      // 1. One-off auth applies only to this call
      await fetcher.get("/api/secret", undefined, { username: "alice", password: "pw1" })
      assert.strictEqual(fetcher.http_auth, undefined)
      assert.strictEqual(
        seenHeaders[0].Authorization,
        `Basic ${Buffer.from("alice:pw1").toString("base64")}`
      )

      // 2. Subsequent call without auth sends NO Authorization header
      await fetcher.get("/api/public")
      assert.strictEqual(seenHeaders[1].Authorization, undefined)

      // 3. Persistent set_http_auth works and can be overridden per-call without mutating it
      fetcher.set_http_auth({ username: "bob", password: "pw2" })
      await fetcher.get("/api/one-off", undefined, { username: "carol", password: "pw3" })
      await fetcher.get("/api/bob-again")

      assert.strictEqual(
        seenHeaders[2].Authorization,
        `Basic ${Buffer.from("carol:pw3").toString("base64")}`
      )
      assert.strictEqual(
        seenHeaders[3].Authorization,
        `Basic ${Buffer.from("bob:pw2").toString("base64")}`
      )
      assert.deepStrictEqual(fetcher.http_auth, { username: "bob", password: "pw2" })

      fetcher.clear_http_auth()
      assert.strictEqual(fetcher.http_auth, undefined)
    }
  )

  await suite.test(
    "_prepare_url supports protocol and defaults to https for remote hosts, http for localhost",
    () => {
      const remoteDefault = new Fetcher({
        hostname: "api.example.com",
        force_hostname: true
      })
      assert.strictEqual(
        remoteDefault._prepare_url("/api/items"),
        "https://api.example.com/api/items"
      )

      const remoteWithPort = new Fetcher({
        hostname: "api.example.com",
        port: 8443,
        protocol: "https",
        force_hostname: true
      })
      assert.strictEqual(
        remoteWithPort._prepare_url("api/items"),
        "https://api.example.com:8443/api/items"
      )

      const localDefault = new Fetcher({
        hostname: "localhost",
        port: 8001,
        force_hostname: true
      })
      assert.strictEqual(localDefault._prepare_url("/api/items"), "http://localhost:8001/api/items")

      const explicitHttp = new Fetcher({
        hostname: "internal.service",
        port: 9000,
        protocol: "http",
        force_hostname: true
      })
      assert.strictEqual(
        explicitHttp._prepare_url("/api/items"),
        "http://internal.service:9000/api/items"
      )
    }
  )

  await suite.test("onUnauthorized callback is invoked on HTTP 401", async (t) => {
    const prevFetch = globalThis.fetch
    globalThis.fetch = async () => new Response("Unauthorized", { status: 401 })
    t.after(() => {
      globalThis.fetch = prevFetch
    })

    let called = 0
    const fetcher = new Fetcher({ hostname: "localhost", port: 8001, force_hostname: true })
    fetcher.set_on_unauthorized(() => {
      called++
    })

    const res = await fetcher.get("/api/private")
    assert.strictEqual(res.ok, false)
    assert.strictEqual(res.status, 401)
    assert.strictEqual(called, 1)
  })
})
