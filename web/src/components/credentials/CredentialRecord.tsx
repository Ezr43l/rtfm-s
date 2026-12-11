import { Copy, Ellipsis, Pencil } from 'lucide-react'
import { formatDate } from '../../lib/api'
import { CredentialActions } from './CredentialActions'
import { credentialTypes, expires, valueFormat, type Entry } from './model'

export function CredentialRecord({ entry, busy, onView, onCopy, onCopyUsername, onDownload, onEdit, onOptions }: {
  entry: Entry
  busy: boolean
  onView: () => void
  onCopy: () => void
  onCopyUsername: () => void
  onDownload: () => void
  onEdit: () => void
  onOptions: () => void
}) {
  const validity = expires(entry)
  const valueLabel = entry.kind === 'password' ? 'Contraseña' : 'Valor'
  return <div className="credential-record">
    <dl className="credential-record-fields">
      <div><dt>Tipo</dt><dd>{credentialTypes[entry.kind].singular}</dd></div>
      {entry.services.length > 0 && <div><dt>Servicios</dt><dd>{entry.services.join(', ')}</dd></div>}
      {entry.certificate && <div><dt>Caducidad</dt><dd>
        {formatDate(entry.certificate.expires_at, false)} {validity && <span className={`credential-${validity.tone}`}>· {validity.label}</span>}
      </dd></div>}
      {entry.kind === 'certificate' && <div><dt>Clave privada</dt><dd>{entry.has_private_key ? 'Disponible' : 'Sin clave privada'}</dd></div>}
    </dl>
    {entry.catalog_status === 'review' && <p className="credential-record-review">
      <strong>Por revisar</strong>{entry.review_note ? ` · ${entry.review_note}` : ''}
    </p>}
    {entry.catalog_status === 'archived' && <p className="credential-record-review"><strong>Archivada</strong></p>}
    {(entry.username || entry.url) && <dl className="credential-record-fields credential-login-record">
      {entry.username && <div><dt>Usuario</dt><dd className="credential-login-username">
        <span>{entry.username}</span>
        <button type="button" className="icon-button" disabled={busy} title="Copiar usuario" aria-label="Copiar usuario"
          onClick={onCopyUsername}><Copy size={16} /></button>
      </dd></div>}
      {entry.url && <div><dt>URL de inicio de sesión</dt><dd>
        <a className="credential-login-link" href={entry.url} target="_blank" rel="noopener noreferrer">{entry.url}</a>
      </dd></div>}
    </dl>}
    <section className="credential-record-value" aria-label={valueLabel}>
      <div><h3>{valueLabel}</h3><span>{valueFormat(entry)}{entry.filename ? ` · ${entry.filename}` : ''}</span></div>
      <div className="credential-row-actions">
        <CredentialActions entry={entry} busy={busy} onView={onView} onCopy={onCopy} onDownload={onDownload} />
      </div>
    </section>
    <section className="credential-record-notes" aria-label="Notas">
      <h3>Notas</h3>
      <p>{entry.notes || 'Sin notas.'}</p>
    </section>
    <div className="credential-record-actions">
      <button type="button" className="button secondary" disabled={busy} onClick={onEdit}><Pencil size={16} /> Editar datos</button>
      <button type="button" className="icon-button" disabled={busy} title="Más opciones" aria-label={`Opciones de ${entry.name}`}
        onClick={onOptions}><Ellipsis size={18} /></button>
    </div>
  </div>
}
