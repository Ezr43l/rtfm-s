import { Copy, Download, Eye } from 'lucide-react'
import type { Entry } from './model'

export function CredentialActions({ entry, busy, onView, onCopy, onDownload }: {
  entry: Entry
  busy: boolean
  onView: () => void
  onCopy: () => void
  onDownload?: () => void
}) {
  const valueLabel = entry.kind === 'password' ? 'contraseña' : 'valor'
  return <>
    {entry.text_preview && <>
      <button type="button" className="icon-button" disabled={busy} title={`Ver ${valueLabel}`}
        aria-label={`Ver ${valueLabel} de ${entry.name}`} onClick={onView}><Eye size={17} /></button>
      <button type="button" className="icon-button" disabled={busy} title={`Copiar ${valueLabel}`}
        aria-label={`Copiar ${valueLabel} de ${entry.name}`} onClick={onCopy}><Copy size={17} /></button>
    </>}
    {onDownload && <button type="button" className="icon-button" disabled={busy} title="Descargar valor"
      aria-label={`Descargar ${entry.name}`} onClick={onDownload}><Download size={17} /></button>}
  </>
}
