import { Ellipsis, KeyRound, ShieldCheck } from 'lucide-react'
import { formatDate } from '../../lib/api'
import { CredentialActions } from './CredentialActions'
import { credentialTypes, expires, type Entry } from './model'

export function CredentialTable({ entries, certificates, busy, onOpen, onView, onCopy, onDownload, onOptions }: {
  entries: Entry[]
  certificates: boolean
  busy: boolean
  onOpen: (entry: Entry) => void
  onView: (entry: Entry) => void
  onCopy: (entry: Entry) => void
  onDownload: (entry: Entry) => void
  onOptions: (entry: Entry) => void
}) {
  return <table className={`credential-table ${certificates ? 'certificate-table' : ''}`}>
    <thead><tr>
      <th scope="col">{certificates ? 'Certificado' : 'Nombre'}</th>
      <th scope="col">{certificates ? 'Caducidad' : 'Tipo'}</th>
      <th scope="col">Servicio</th>
      {certificates && <th scope="col">Clave privada</th>}
      <th scope="col" className="credential-actions-heading">Acciones</th>
    </tr></thead>
    <tbody>{entries.map(entry => {
      const { singular } = credentialTypes[entry.kind]
      const Icon = certificates ? ShieldCheck : KeyRound
      const validity = expires(entry)
      const services = entry.services.join(', ')
      const labels = entry.certificate
        ? [formatDate(entry.certificate.expires_at, false), validity?.label, services].filter(Boolean).join(' · ')
        : [singular, services].filter(Boolean).join(' · ')
      return <tr key={entry.id}>
        <th scope="row">
          <div className="credential-name">
            <span className="credential-glyph" data-kind={entry.kind}><Icon size={17} aria-hidden /></span>
            <div className="credential-name-text">
              <button type="button" className="credential-title" disabled={busy} onClick={() => onOpen(entry)}>{entry.name}</button>
              {entry.catalog_status === 'review' && <small className="credential-review" title={entry.review_note ?? undefined}>Por revisar</small>}
              {!entry.text_preview && <small className="credential-file-label">Archivo binario</small>}
              <small className="credential-row-summary">{labels}</small>
            </div>
          </div>
        </th>
        <td>{entry.certificate ? <div className="credential-validity">
          <span>{formatDate(entry.certificate.expires_at, false)}</span>
          {validity && <small className={`credential-${validity.tone}`}>{validity.label}</small>}
        </div> : <span className="credential-kind">{singular}</span>}</td>
        <td><span className="credential-services" title={services || undefined}>{services || '—'}</span></td>
        {certificates && <td>{entry.has_private_key ? 'Disponible' : '—'}</td>}
        <td><div className="credential-row-actions">
          <CredentialActions entry={entry} busy={busy} onView={() => onView(entry)} onCopy={() => onCopy(entry)} onDownload={() => onDownload(entry)} />
          <button type="button" className="icon-button credential-more" disabled={busy} title="Más opciones"
            aria-label={`Opciones de ${entry.name}`} onClick={() => onOptions(entry)}><Ellipsis size={18} /></button>
        </div></td>
      </tr>
    })}</tbody>
  </table>
}
