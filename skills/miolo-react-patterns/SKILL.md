---
name: miolo-react-patterns
description: React patterns and conventions for miolo client applications. Use when creating React components, contexts, hooks, pages, or organizing client-side code in miolo apps. For data loading with SSR, see miolo-ssr skill.
---

# Miolo React Patterns

React patterns and conventions for miolo client-side applications (`src/cli/`).

## Component Organization

```
src/cli/
├── components/        # Reusable UI components (shadcn/ui in ui/)
├── context/           # React contexts (data, session, theme, ui)
├── hooks/             # Custom React hooks
├── layout/            # Layout components (main-layout.jsx, sidebar, nav)
├── lib/               # Client utilities
└── pages/             # Feature-organized pages (dash, offline, security, todos)
```

## Three-File Strictly-Typed Context Pattern

Every context follows a three-file pattern with JSDoc `@typedef`:

```
context/feature/
├── FeatureContext.mjs     # createContext()
├── FeatureProvider.jsx    # Provider component (exports @typedef FeatureContextData)
└── useFeatureContext.mjs  # Consumer hook (returns @type {FeatureContextData})
```

### Consumer Hook Example

```javascript
// @ts-check
import { useContext } from "react"
import FeatureContext from "./FeatureContext.mjs"

/**
 * @typedef {import("./FeatureProvider.jsx").FeatureContextData} FeatureContextData
 */

/**
 * @returns {FeatureContextData}
 */
export default function useFeatureContext() {
  const context = useContext(FeatureContext)
  if (!context) {
    throw new Error("useFeatureContext must be used within FeatureProvider")
  }
  return context
}
```

## Data Fetching: Always Use `useSsrData` and `fetcher`

Never use raw `fetch('/api/...')` in Miolo React components. Always use `useSsrData` (for SSR-hydrated / cached reads) and `fetcher` from `useSessionContext()` (for mutations and ad-hoc requests):

- `fetcher` automatically includes cookies (`credentials: "include"`), attaches `x-socket-id` for targeted WebSocket invalidation, parses JSON responses, and triggers automatic logout/cleanup on HTTP `401`.
- Per-call `http_auth` passed to `fetcher.get/post(..., auth)` is scoped to that single request (never persisted).

```javascript
import useSessionContext from "#cli/context/session/useSessionContext.mjs"
import TodoList from "#ns/models/TodoList.mjs"

export function useTodosData() {
  const { fetcher, useSsrData } = useSessionContext()

  const { data: todos, refresh, ready } = useSsrData("todos", {
    url: "/api/todo/list",
    model: TodoList,
    cache: true
  })

  const addTodo = async (description) => {
    const res = await fetcher.post("/api/todo/upsave", { description })
    if (res.ok) {
      await refresh()
    }
    return res
  }

  return { todos, loading: !ready, refresh, addTodo }
}
```

## Layout Components

Layouts wrap nested routes with `<Outlet />` from `"react-router"`:

```javascript
import { Outlet } from "react-router"
import AppSidebar from "./app-sidebar.jsx"

export default function MainLayout() {
  return (
    <div className="flex min-h-screen">
      <AppSidebar />
      <main className="flex-1 p-4 md:p-6">
        <Outlet />
      </main>
    </div>
  )
}
```

## Responsive & Component Best Practices

1. **Always use import aliases** (`#cli/`, `#ns/`, `#static/`) — never relative `../../` climbs across layers.
2. **Extensions:** `.jsx` for JSX components, `.mjs` for pure JS (hooks, contexts, utilities).
3. **Mobile-first responsive layouts:** Stack action panels above content on mobile and place side-by-side on desktop (e.g. `flex flex-col-reverse md:flex-row`).
4. **SSR-safe browser APIs:** Guard `window`, `document`, and `localStorage` with `typeof window !== "undefined"` so SSR never throws.
5. **Destructure props** in function signatures and always render loading/empty/error states.
6. **Keep business logic in `#ns/models/`** (`MioloModel` / `MioloArray`), not inside JSX components.
7. **Lint with Biome:** Run `npm run lint:fix && npm run lint` and `npm run lint:types`.
