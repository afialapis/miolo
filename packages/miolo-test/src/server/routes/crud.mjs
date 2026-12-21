export default [
  // for `app` tests
  {
    prefix: "/crud",
    auth: {
      require: "read-only",
      action: "redirect",
      redirect_url: "/"
    },
    routes: [
      {
        name: "todos"
      }
    ]
  },
  // for `restart` and `routes` tests (unauthenticated)
  {
    prefix: "/api",
    auth: { require: false },
    bodyField: undefined,
    routes: ["test_01"]
  },
  {
    prefix: "/rebody",
    auth: { require: false },
    bodyField: "rebody",
    routes: [
      {
        name: "test_01"
      }
    ]
  }
]
