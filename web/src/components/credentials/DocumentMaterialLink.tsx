import { ExternalLink, UserRound } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { api, copyCustodyText, downloadCustody, readCustodyText } from '../../lib/api'
import { CredentialActions } from './CredentialActions'
import { CredentialPreview } from './CredentialPreview'
import { credentialFilename, type Entry } from './model'

type LinkedEntry = Entry & { has_username: boolean; has_url: boolean }

async function openLoginUrl(path: string, signal: AbortSignal) {
  // Open the tab within the click so the browser allows navigation after authorization.
  const tab = window.open('about:blank', '_blank')
  if (!tab) throw new Error('El navegador bloqueó la nueva pestaña.')
  tab.opener = null
  try {
    const url = new URL(await readCustodyText(path, signal))
    if (signal.aborted || tab.closed) return
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('La URL de inicio de sesión no es válida.')
    const link = tab.document.createElement('a')
    link.href = url.href
    link.rel = 'noreferrer'
    tab.document.body.append(link)
    link.click()
  } catch (error) {
    tab.close()
    throw error
  } finally {
    if (signal.aborted) tab.close()
  }
}

export function DocumentMaterialLink({ path, children }: { path: string; children: ReactNode }) {
  const [entry, setEntry] = useState<LinkedEntry>()
  const [unavailable, setUnavailable] = useState(false)
  const [viewing, setViewing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ message: string; error?: boolean }>()
  const action = useRef<AbortController | null>(null)
  const closePreview = useCallback(() => setViewing(false), [])

  useEffect(() => {
    const controller = new AbortController()
    api<LinkedEntry>(`${path}?include_notes=false`, { signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) setEntry(result)
    }).catch(() => {
      if (!controller.signal.aborted) setUnavailable(true)
    })
    return () => { controller.abort(); action.current?.abort() }
  }, [path])

  if (!entry) return <>{children}{unavailable && <span className="document-material-status">Acceso no disponible</span>}</>

  async function run(operation: (signal: AbortSignal) => Promise<void>, success?: string) {
    if (action.current) return
    const controller = new AbortController()
    action.current = controller
    setBusy(true); setNotice(undefined)
    try {
      await operation(controller.signal)
      if (!controller.signal.aborted && success) setNotice({ message: success })
    } catch (error) {
      if (!controller.signal.aborted) setNotice({ message: error instanceof Error ? error.message : 'No se pudo acceder a la entrada.', error: true })
    } finally {
      action.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  const download = () => void run(signal => downloadCustody(`${path}/use`, credentialFilename(entry), signal), 'Descarga iniciada.')
  const showDownload = !entry.text_preview || entry.kind === 'file' || entry.kind === 'ssh' || entry.kind === 'certificate'
  const copyValueNotice = entry.kind === 'password' ? 'Contraseña copiada.' : 'Valor copiado.'
  return <span className="document-material">
    {children}{' '}
    <span className="document-material-actions">
      {entry.has_username && <button type="button" className="icon-button" disabled={busy} title="Copiar usuario"
        aria-label={`Copiar usuario de ${entry.name}`}
        onClick={() => void run(signal => copyCustodyText(`${path}/use?part=username`, signal), 'Usuario copiado.')}><UserRound size={17} /></button>}
      <CredentialActions entry={entry} busy={busy} onView={() => { setNotice(undefined); setViewing(true) }}
        onCopy={() => void run(signal => copyCustodyText(`${path}/use`, signal), copyValueNotice)}
        onDownload={showDownload ? download : undefined} />
      {entry.has_url && <button type="button" className="icon-button" disabled={busy} title="Abrir URL de inicio de sesión"
        aria-label={`Abrir URL de inicio de sesión de ${entry.name}`}
        onClick={() => void run(signal => openLoginUrl(`${path}/use?part=url`, signal))}><ExternalLink size={17} /></button>}
    </span>
    {notice && <span className={`document-material-status${notice.error ? ' danger-text' : ''}`} role={notice.error ? 'alert' : 'status'}>{notice.message}</span>}
    {viewing && <CredentialPreview entry={entry} onDismiss={closePreview} />}
  </span>
}
