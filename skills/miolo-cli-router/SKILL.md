---
name: miolo-cli-router
description: Client-side routing patterns with react-router for miolo applications. Use when implementing page navigation, route structure, or understanding the client-side routing hierarchy in miolo apps. For page data preloading with SSR, see miolo-ssr skill.
---

# Miolo Client-Side Routing

Client-side routing patterns using `react-router` in miolo applications.

## Entry Points (DO NOT MODIFY)

Miolo manages routing with two entry points that should not be modified except for specific needs:

- **Client (`src/cli/entry-cli.jsx`):** Uses `hydrateRoot` + `<AppBrowser>` + `<BrowserRouter><App /></BrowserRouter>`.
- **Server (`src/server/miolo/ssr/entry-server.jsx`):** Uses `<AppServer>` + `<StaticRouter>`.

## Developer Starting Points

### 1. `App.jsx` — Root Providers

**File:** `src/cli/App.jsx`

```javascript
import { intre_locale_init } from "intre"
import SessionProvider from "#cli/context/session/SessionProvider.jsx"
import ThemeProvider from "#cli/context/theme/ThemeProvider.jsx"
import UIProvider from "#cli/context/ui/UIProvider.jsx"
import Index from "#cli/pages/Index.jsx"

intre_locale_init("es")

export default function App() {
  return (
    <ThemeProvider defaultTheme="dark" storageKey="vite-ui-theme">
      <UIProvider>
        <SessionProvider>
          <Index />
        </SessionProvider>
      </UIProvider>
    </ThemeProvider>
  )
}
```

### 2. `Index.jsx` — Auth Split & `DataProvider`

**File:** `src/cli/pages/Index.jsx`

Mount `DataProvider` **only when `authenticated` is true** so unauthenticated visits on `<IndexOffline />` do not fire `401` API calls:

```javascript
import DataProvider from "#cli/context/data/DataProvider.jsx"
import useSessionContext from "#cli/context/session/useSessionContext.mjs"
import IndexOffline from "#cli/pages/IndexOffline.jsx"
import IndexOnline from "#cli/pages/IndexOnline.jsx"

export default function Index() {
  const { authenticated } = useSessionContext()

  if (!authenticated) {
    return <IndexOffline />
  }

  return (
    <DataProvider>
      <IndexOnline />
    </DataProvider>
  )
}
```

> When a session expires mid-use and an API returns `401`, `MioloContextProvider` automatically clears `authenticated` to `false` (and wipes IndexedDB SSR cache), cleanly transitioning back to `<IndexOffline />`.

## Authenticated Routes (`IndexOnline.jsx`)

```javascript
import { Route, Routes } from "react-router"
import MainLayout from "#cli/layout/main-layout.jsx"
import Dashboard from "#cli/pages/dash/Dashboard.jsx"
import Security from "#cli/pages/security/Security.jsx"

export default function IndexOnline() {
  return (
    <Routes>
      <Route path="/" element={<MainLayout />}>
        <Route index element={<Dashboard />} />
        <Route path="security" element={<Security />} />
        <Route path="*" element={<Dashboard />} />
      </Route>
    </Routes>
  )
}
```

`MainLayout` renders nested child routes via `<Outlet />` from `"react-router"`.

## Unauthenticated Routes (`IndexOffline.jsx`)

```javascript
import { Route, Routes } from "react-router"
import Login from "#cli/pages/offline/Login.jsx"

export default function IndexOffline() {
  return (
    <Routes>
      <Route index element={<Login />} />
      <Route path="*" element={<Login />} />
    </Routes>
  )
}
```

## Common `react-router` Patterns

- **Dynamic params:** `<Route path="todo/:id" element={<TodoDetail />} />` + `const { id } = useParams()`
- **Links:** `<Link to="/security">Security</Link>`
- **Programmatic navigation:** `const navigate = useNavigate(); navigate("/security")`
- **Search params:** `const [searchParams, setSearchParams] = useSearchParams()`
- **Current location:** `const location = useLocation()`

## Best Practices

1. Keep `entry-cli.jsx` and `entry-server.jsx` untouched unless strictly required.
2. Mount authenticated data providers inside `Index.jsx` after the `if (!authenticated)` check.
3. Organize pages by feature under `src/cli/pages/` and always use `#cli/` import aliases.
4. Always include a catch-all `<Route path="*" ... />` in both `IndexOnline` and `IndexOffline`.
