import { Copy, EyeOff } from 'lucide-react'
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { readCustodyText } from '../../lib/api'
import { LoadingState } from '../Feedback'
import { CredentialModal } from './CredentialModal'
import { endpoint, type Entry } from './model'

export function CredentialPreview({ entry, onDismiss }: { entry: Entry; onDismiss: () => void }) {
  const [value, setValue] = useState<string>()
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    let timer: number | undefined
    readCustodyText(`${endpoint(entry)}/use`, controller.signal).then(result => {
      if (controller.signal.aborted) return
      setValue(result)
      timer = window.setTimeout(onDismiss, 45_000)
    }).catch(caught => { if (!controller.signal.aborted) setError(caught.message) })
    const hide = () => { if (document.hidden) onDismiss() }
    document.addEventListener('visibilitychange', hide)
    window.addEventListener('beforeprint', onDismiss)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', hide)
      window.removeEventListener('beforeprint', onDismiss)
    }
  }, [entry, onDismiss, attempt])

  return createPortal(<CredentialModal title={entry.name} onClose={onDismiss}>
    <div className="modal-body form-stack">
      {value !== undefined
        ? <><pre className="credential-preview-text" aria-label="Valor de la credencial">{value}</pre>
          <div className="credential-preview-status" role="status">{copied ? 'Valor copiado.' : 'Se oculta automáticamente en 45 segundos.'}</div>
        </>
        : error
          ? <div role="alert" className="form-error">{error}
            <button type="button" className="button secondary" onClick={() => { setError(''); setAttempt(value => value + 1) }}>Reintentar</button>
          </div>
          : <LoadingState label="Obteniendo el valor…" />}
      {value !== undefined && error && <div role="alert" className="form-error">{error}</div>}
      <div className="modal-actions">
        <button type="button" className="button secondary" onClick={onDismiss}><EyeOff size={17} /> Ocultar</button>
        {value !== undefined && <button type="button" className="button primary" onClick={() => {
          if (!navigator.clipboard) {
            setError('El navegador no permite utilizar el portapapeles en esta conexión.')
            return
          }
          void navigator.clipboard.writeText(value).then(() => { setCopied(true); setError('') })
            .catch(() => setError('El navegador no permitió copiar el valor.'))
        }}><Copy size={17} /> Copiar valor</button>}
      </div>
    </div>
  </CredentialModal>, document.body)
}
