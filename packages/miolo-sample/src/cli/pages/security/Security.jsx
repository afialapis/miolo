import { useCallback } from "react"
import useBreads from "#cli/context/data/useBreads.mjs"
import useSessionContext from "#cli/context/session/useSessionContext.mjs"
import useUIContext from "#cli/context/ui/useUIContext.mjs"
import SecurityForm from "./SecurityForm.jsx"

export default function Security() {
  const { fetcher } = useSessionContext()
  const { toast } = useUIContext()

  const passwordChange = useCallback(
    async (pwds) => {
      try {
        const params = { passwords: pwds }
        const resp = await fetcher.post("/api/user/chpwd", params)
        if (resp.ok === true) {
          toast.success(resp.data.msg)
        } else {
          toast.error(resp.error)
        }

        return { ok: resp.ok, error: resp?.error }
      } catch (e) {
        return { ok: false, error: `Error al modificar la contraseña: ${e}` }
      }
    },
    [fetcher, toast]
  )

  useBreads(() => [["/", "Inicio"], ["Seguridad"]], [])

  return (
    <div className="flex flex-1 items-center justify-center">
      <div className="w-full max-w-xs">
        <SecurityForm onChangePassword={passwordChange} />
      </div>
    </div>
  )
}
