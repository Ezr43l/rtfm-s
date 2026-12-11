import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { api, ApiError, jsonBody, SESSION_LOST_EVENT, setCsrfToken } from '../lib/api'
import type { Session } from '../types'

export const COOKIE_NOT_KEPT = 'COOKIE_NOT_KEPT'

interface AuthValue {
  session: Session | null
  loading: boolean
  /** Motivo por el que se perdió una sesión abierta, para explicarlo en el acceso. */
  lostReason: string
  login: (actor: string, credential: string, otp?: string) => Promise<void>
  logout: () => Promise<void>
  refresh: () => Promise<void>
}

const AuthContext = createContext<AuthValue | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [loading, setLoading] = useState(true)
  const [lostReason, setLostReason] = useState('')

  const refresh = useCallback(async () => {
    try {
      const current = await api<Session>('/auth/session')
      setSession(current)
      setCsrfToken(current.csrf_token)
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 401) throw error
      setSession(null)
      setCsrfToken('')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void refresh() }, [refresh])

  useEffect(() => {
    let checking = false
    const verify = async () => {
      if (checking) return
      checking = true
      try {
        await api<Session>('/auth/session')
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          setLostReason(error.message || 'La sesión no es válida o ha caducado.')
          setSession(null)
          setCsrfToken('')
        }
      } finally { checking = false }
    }
    const onLost = () => { void verify() }
    window.addEventListener(SESSION_LOST_EVENT, onLost)
    return () => window.removeEventListener(SESSION_LOST_EVENT, onLost)
  }, [])

  const login = useCallback(async (actor: string, credential: string, otp?: string) => {
    const current = await api<Session>('/auth/session', { method: 'POST', ...jsonBody({ actor, credential, otp: otp || null }) })
    try {
      await api<Session>('/auth/session')
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        throw new ApiError(401, 'El servidor aceptó el acceso, pero el navegador no guardó la sesión. Abre RTFM desde su dirección HTTPS habitual.', COOKIE_NOT_KEPT)
      }
      throw error
    }
    setLostReason('')
    setSession(current)
    setCsrfToken(current.csrf_token)
  }, [])

  const logout = useCallback(async () => {
    await api('/auth/session', { method: 'DELETE' })
    setSession(null)
    setCsrfToken('')
  }, [])

  const value = useMemo(() => ({ session, loading, lostReason, login, logout, refresh }), [session, loading, lostReason, login, logout, refresh])
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth() {
  const value = useContext(AuthContext)
  if (!value) throw new Error('useAuth debe usarse dentro de AuthProvider')
  return value
}
