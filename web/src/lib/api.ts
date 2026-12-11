const API_ROOT = '/api/v1'

export class ApiError extends Error {
  status: number
  code: string
  requestId?: string

  constructor(status: number, message: string, code = 'UNKNOWN', requestId?: string) {
    super(message)
    this.status = status
    this.code = code
    this.requestId = requestId
  }
}

/** Se emite cuando el servidor deja de reconocer la sesión mientras la aplicación está abierta. */
export const SESSION_LOST_EVENT = 'rtfm:session-lost'

/**
 * Dirección segura a la que conviene ir cuando la página se abrió sin cifrar.
 * Las cookies de sesión seguras no se guardan sobre HTTP, así que el acceso
 * parecería funcionar y cada petición posterior sería rechazada.
 */
export function secureAlternative(activeUrl: string | null | undefined): string | null {
  if (window.location.protocol !== 'http:' || !activeUrl) return null
  try {
    const target = new URL(activeUrl)
    if (target.protocol !== 'https:' || target.origin === window.location.origin) return null
    return target.origin + window.location.pathname + window.location.search + window.location.hash
  } catch {
    return null
  }
}

let csrfToken = sessionStorage.getItem('rtfm-csrf') || ''

export function setCsrfToken(value: string) {
  csrfToken = value
  if (value) sessionStorage.setItem('rtfm-csrf', value)
  else sessionStorage.removeItem('rtfm-csrf')
}

export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const method = (options.method || 'GET').toUpperCase()
  const headers = new Headers(options.headers)
  if (options.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && csrfToken) headers.set('X-CSRF-Token', csrfToken)
  const response = await fetch(`${API_ROOT}${path}`, { ...options, headers, credentials: 'same-origin' })
  if (response.status === 204) return undefined as T
  const body = await response.json().catch(() => ({}))
  if (!response.ok) {
    const error = body.error || {}
    if (response.status === 401 && !path.startsWith('/auth/')) window.dispatchEvent(new Event(SESSION_LOST_EVENT))
    throw new ApiError(response.status, error.message || `Error HTTP ${response.status}`, error.code, error.request_id)
  }
  return body as T
}

export function jsonBody(value: unknown): Pick<RequestInit, 'body' | 'headers'> {
  return { body: JSON.stringify(value), headers: { 'Content-Type': 'application/json' } }
}

export function formatDate(value?: string | null, includeTime = true): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return new Intl.DateTimeFormat('es-ES', includeTime
    ? { dateStyle: 'medium', timeStyle: 'short' }
    : { dateStyle: 'medium' }).format(date)
}

export function relativeDate(value?: string | null): string {
  if (!value) return 'Sin datos'
  const seconds = Math.round((new Date(value).getTime() - Date.now()) / 1000)
  const formatter = new Intl.RelativeTimeFormat('es', { numeric: 'auto' })
  const ranges: [number, Intl.RelativeTimeFormatUnit][] = [[31536000, 'year'], [2592000, 'month'], [86400, 'day'], [3600, 'hour'], [60, 'minute']]
  for (const [amount, unit] of ranges) if (Math.abs(seconds) >= amount) return formatter.format(Math.round(seconds / amount), unit)
  return formatter.format(seconds, 'second')
}

export async function readCustody(path: string, signal?: AbortSignal): Promise<Blob> {
  const separator = path.includes('?') ? '&' : '?'
  const response = await fetch(`${API_ROOT}${path}${separator}representation=usable`, {
    method: 'POST',
    headers: { 'X-CSRF-Token': csrfToken },
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    signal,
  })
  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    throw new ApiError(response.status, body.error?.message || `Error HTTP ${response.status}`)
  }
  if (response.headers.get('Content-Type')?.split(';')[0] !== 'application/octet-stream') {
    throw new Error('El servidor no devolvió el valor solicitado.')
  }
  return response.blob()
}

export async function readCustodyText(path: string, signal?: AbortSignal): Promise<string> {
  const data = await readCustody(path, signal)
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await data.arrayBuffer())
    if (Array.from(text).some(char => {
      const code = char.charCodeAt(0)
      return (code < 32 && !['\t', '\r', '\n'].includes(char)) || (code >= 127 && code <= 159)
    })) throw new Error()
    return text
  } catch {
    throw new Error('Este valor no está disponible como texto. Puedes descargarlo.')
  }
}

export async function copyCustodyText(path: string, signal?: AbortSignal): Promise<void> {
  if (!navigator.clipboard) throw new Error('El navegador no permite utilizar el portapapeles en esta conexión.')
  const text = readCustodyText(path, signal)
  try {
    if (typeof ClipboardItem !== 'undefined' && navigator.clipboard.write) {
      // Some browsers require clipboard writes to start in the click handler.
      const content = text.then(value => new Blob([value], { type: 'text/plain' }))
      void content.catch(() => {})
      await navigator.clipboard.write([new ClipboardItem({ 'text/plain': content })])
    } else {
      await navigator.clipboard.writeText(await text)
    }
  } catch {
    await text // Preserve the API's error if reading the value failed.
    throw new Error('El navegador no permitió copiar el valor.')
  }
}

export async function downloadCustody(path: string, filename: string, signal?: AbortSignal): Promise<void> {
  const data = await readCustody(path, signal)
  if (signal?.aborted) return
  const link = document.createElement('a')
  const url = URL.createObjectURL(data)
  link.href = url
  link.download = filename
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}
