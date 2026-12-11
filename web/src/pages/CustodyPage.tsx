import { Download, KeyRound, Link2, Pencil, Plus, Search, ShieldCheck, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { CredentialModal } from '../components/credentials/CredentialModal'
import { CredentialPreview } from '../components/credentials/CredentialPreview'
import { CredentialRecord } from '../components/credentials/CredentialRecord'
import { CredentialTable } from '../components/credentials/CredentialTable'
import { EntryDialog } from '../components/credentials/CredentialForms'
import { credentialFilename, credentialTypes, endpoint, normalizeCredentialSearch as normalize, type Entry, type Kind } from '../components/credentials/model'
import { EmptyState, ErrorState, LoadingState, PageHeader } from '../components/Feedback'
import { copyText } from '../lib/clipboard'
import { api, copyCustodyText, downloadCustody } from '../lib/api'
import './custody.css'

type Dialog =
  | { mode: 'create' }
  | { mode: 'record' | 'details' | 'value' | 'access' | 'view' | 'options' | 'remove'; entry: Entry }

const credentialKinds: Kind[] = ['password', 'token', 'ssh', 'file']

export function CustodyPage({ certificates = false }: { certificates?: boolean }) {
  const { scopeId, entryId } = useParams()
  const [data, setData] = useState<Entry[]>()
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [actionError, setActionError] = useState('')
  const [notice, setNotice] = useState('')
  const [revision, setRevision] = useState(0)
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState('all')
  const [service, setService] = useState('all')
  const [showArchived, setShowArchived] = useState(false)
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [busy, setBusy] = useState(false)
  const dismiss = useCallback(() => setDialog(null), [])
  const refresh = () => setRevision(value => value + 1)

  useEffect(() => {
    const controller = new AbortController()
    const options = { signal: controller.signal }
    setData(undefined); setLoading(true); setLoadError('')
    const entries = scopeId && entryId
      ? api<Entry>(`/custody/${scopeId}/${entryId}`, options).then(entry => [entry])
      : api<{ items: Entry[] }>(`/custody/entries?include_archived=true${certificates ? '&kind=certificate' : ''}`, options).then(result => result.items)
    entries.then(items => {
      if (!controller.signal.aborted) setData(items)
    }).catch(caught => {
      if (!controller.signal.aborted) setLoadError(caught.message)
    }).finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [scopeId, entryId, revision, certificates])

  const catalogEntries = (data ?? []).filter(entry => entryId || (entry.kind === 'certificate') === certificates)
  const archivedCount = catalogEntries.filter(entry => entry.catalog_status === 'archived').length
  const list = entryId ? catalogEntries : catalogEntries.filter(entry => (entry.catalog_status === 'archived') === showArchived)
  const serviceOptions = new Map<string, string>()
  for (const entry of list) {
    for (const name of entry.services) serviceOptions.set(`service:${normalize(name)}`, name)
  }
  const services = [...serviceOptions].sort((a, b) => a[1].localeCompare(b[1], 'es'))
  const search = normalize(query.trim())
  const filtered = list.filter(entry => {
    if (kind !== 'all' && entry.kind !== kind) return false
    if (service === 'none' && entry.services.length) return false
    if (service !== 'none' && service !== 'all' && !entry.services.some(name => `service:${normalize(name)}` === service)) return false
    return !search || [entry.name, credentialTypes[entry.kind].singular, entry.filename ?? '', ...entry.services]
      .some(text => normalize(text).includes(search))
  })
  if (certificates) filtered.sort((a, b) => (a.certificate?.expires_at ?? '~').localeCompare(b.certificate?.expires_at ?? '~'))
  const directEntry = entryId ? list[0] : undefined
  const title = entryId ? directEntry?.name ?? 'Ficha de acceso' : certificates ? 'Certificados' : 'Credenciales'
  const hasFilters = Boolean(search || kind !== 'all' || service !== 'all')
  const countLabel = certificates
    ? list.length === 1 ? 'certificado' : 'certificados'
    : list.length === 1 ? 'credencial' : 'credenciales'
  const archiveLabel = certificates
    ? list.length === 1 ? 'archivado' : 'archivados'
    : list.length === 1 ? 'archivada' : 'archivadas'

  function open(next: Dialog) {
    setActionError(''); setNotice(''); setDialog(next)
  }

  async function perform(action: () => Promise<void>, success?: string) {
    setActionError(''); setNotice(''); setBusy(true)
    try {
      await action()
      if (success) setNotice(success)
    } catch (caught) {
      setActionError(caught instanceof Error ? caught.message : 'La operación no se pudo completar.')
    } finally { setBusy(false) }
  }

  function copy(entry: Entry) {
    void perform(() => copyCustodyText(`${endpoint(entry)}/use`), 'Valor copiado.')
  }

  function saveSuccess(message: string) {
    dismiss(); setActionError(''); setNotice(message); refresh()
  }

  function download(entry: Entry, privateKey = false) {
    const filename = privateKey ? 'clave-privada.pem' : credentialFilename(entry)
    void perform(() => downloadCustody(`${endpoint(entry)}/use${privateKey ? '?part=private_key' : ''}`, filename), 'Descarga iniciada.')
  }

  function openRecord(entry: Entry, mode: 'record' | 'details' = 'record') {
    if (entry.notes !== undefined) open({ mode, entry })
    else void perform(async () => open({ mode, entry: await api<Entry>(endpoint(entry)) }))
  }

  function record(entry: Entry) {
    return <CredentialRecord entry={entry} busy={busy} onView={() => open({ mode: 'view', entry })}
      onCopy={() => copy(entry)} onDownload={() => download(entry)} onEdit={() => openRecord(entry, 'details')}
      onCopyUsername={() => void perform(() => copyCustodyText(`${endpoint(entry)}/use?part=username`), 'Usuario copiado.')}
      onOptions={() => open({ mode: 'options', entry })} />
  }

  return <>
    <PageHeader title={title} actions={!entryId && data &&
      <button type="button" className="button primary" disabled={busy} onClick={() => open({ mode: 'create' })}>
        <Plus size={17} /> {certificates ? 'Importar certificado' : 'Añadir credencial'}
      </button>
    } />
    {loadError && <ErrorState message={loadError} retry={refresh} />}
    {actionError && dialog?.mode !== 'options' && dialog?.mode !== 'remove' && dialog?.mode !== 'record' && <ErrorState message={actionError} />}
    {notice && dialog?.mode !== 'record' && <p className="credential-notice" role="status">{notice}</p>}
    {loading && <LoadingState label={certificates ? 'Cargando certificados…' : 'Cargando credenciales…'} />}
    {!entryId && data && list.length > 0 && <div className="credential-toolbar">
      <label className="credential-search">
        <Search size={18} aria-hidden />
        <input type="search" aria-label={certificates ? 'Buscar certificados' : 'Buscar credenciales'} placeholder="Buscar por nombre o servicio"
          value={query} onChange={event => setQuery(event.target.value)} />
      </label>
      <div className="credential-filters">
        {!certificates && <label className="credential-filter">
          <span>Tipo</span><select value={kind} onChange={event => setKind(event.target.value)}>
            <option value="all">Todos</option>
            {credentialKinds.map(value => <option key={value} value={value}>{credentialTypes[value].label}</option>)}
          </select>
        </label>}
        <label className="credential-filter">
          <span>Servicio</span><select value={service} onChange={event => setService(event.target.value)}>
            <option value="all">Todos</option>
            {services.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
            {list.some(entry => !entry.services.length) && <option value="none">Sin servicio</option>}
          </select>
        </label>
      </div>
    </div>}
    {!entryId && data && (archivedCount > 0 || showArchived) &&
      <button type="button" className="button ghost credential-archive-toggle" aria-pressed={showArchived}
        onClick={() => { setShowArchived(value => !value); setQuery(''); setKind('all'); setService('all') }}>
        {showArchived ? 'Volver al catálogo' : `Ver ${certificates ? 'archivados' : 'archivadas'} (${archivedCount})`}
      </button>}
    {directEntry && <section className="credential-direct">
      <Link className="text-link" to={directEntry.kind === 'certificate' ? '/certificates' : '/credentials'}>
        {directEntry.kind === 'certificate' ? 'Volver a certificados' : 'Volver a credenciales'}
      </Link>
      {record(directEntry)}
    </section>}
    {!entryId && data && (filtered.length ? <>
      <p className="credential-count" role="status">
        {hasFilters ? `${filtered.length} de ${list.length}` : list.length} {countLabel}{showArchived ? ` ${archiveLabel}` : ''}
      </p>
      <CredentialTable entries={filtered} certificates={certificates} busy={busy} onOpen={openRecord}
        onView={entry => open({ mode: 'view', entry })} onCopy={copy} onDownload={download}
        onOptions={entry => open({ mode: 'options', entry })} />
    </> : hasFilters
      ? <EmptyState title="No hay coincidencias" description="Cambia la búsqueda o los filtros."
        action={<button type="button" className="button secondary" onClick={() => { setQuery(''); setKind('all'); setService('all') }}>Limpiar filtros</button>} />
      : <EmptyState title={certificates ? 'Aún no hay certificados' : 'Aún no hay credenciales'}
        description={showArchived ? 'Las entradas archivadas siguen disponibles desde su enlace.'
          : certificates ? 'Importa un certificado y, si lo necesitas, su clave privada.' : 'Añade una contraseña, un token, una clave SSH o un archivo.'} />)}
    {dialog?.mode === 'record' && <CredentialModal title={dialog.entry.name} onClose={dismiss} busy={busy}>
      <div className="modal-body form-stack">
        {record(dialog.entry)}
        {actionError && <div role="alert" className="form-error">{actionError}</div>}
        {notice && <p className="credential-notice" role="status">{notice}</p>}
      </div>
    </CredentialModal>}
    {dialog?.mode === 'view' && <CredentialPreview entry={dialog.entry} onDismiss={dismiss} />}
    {dialog && (dialog.mode === 'create' || dialog.mode === 'details' || dialog.mode === 'value' || dialog.mode === 'access') && data &&
      <EntryDialog form={dialog.mode === 'create' ? { mode: 'create' } : { mode: dialog.mode, entry: dialog.entry }}
        certificates={certificates} onDismiss={dismiss} onSaved={() => saveSuccess('Entrada guardada.')} />}
    {dialog?.mode === 'options' && <CredentialModal title={dialog.entry.name} onClose={dismiss} busy={busy}>
      <div className="modal-body credential-options">
        {actionError && <div role="alert" className="form-error">{actionError}</div>}
        <button type="button" className="credential-option" disabled={busy} onClick={() => openRecord(dialog.entry, 'details')}><Pencil size={17} /> Editar datos</button>
        <button type="button" className="credential-option" disabled={busy} onClick={() => open({ mode: 'value', entry: dialog.entry })}><KeyRound size={17} /> Cambiar valor</button>
        <button type="button" className="credential-option" disabled={busy} onClick={() => open({ mode: 'access', entry: dialog.entry })}><ShieldCheck size={17} /> Permisos de uso</button>
        {dialog.entry.has_private_key && <button type="button" className="credential-option" disabled={busy} onClick={() => download(dialog.entry, true)}><Download size={17} /> Descargar clave privada</button>}
        <button type="button" className="credential-option" disabled={busy} onClick={() => {
          void perform(async () => {
            await copyText(`[Entrada](${endpoint(dialog.entry)})`)
            dismiss()
          }, 'Enlace Markdown copiado.')
        }}><Link2 size={17} /> Copiar enlace para documento</button>
        {!entryId && <button type="button" className="credential-option credential-danger" disabled={busy} onClick={() => open({ mode: 'remove', entry: dialog.entry })}><Trash2 size={17} /> Eliminar entrada…</button>}
      </div>
    </CredentialModal>}
    {dialog?.mode === 'remove' && <CredentialModal title="Eliminar entrada" onClose={dismiss} busy={busy}>
      <div className="modal-body form-stack">
        <p>Se eliminará <strong>{dialog.entry.name}</strong> y sus enlaces dejarán de funcionar.</p>
        {actionError && <div role="alert" className="form-error">{actionError}</div>}
        <div className="modal-actions">
          <button type="button" className="button secondary" disabled={busy} onClick={dismiss}>Cancelar</button>
          <button type="button" disabled={busy} className="button danger-button" onClick={() => void perform(async () => {
            await api(endpoint(dialog.entry), { method: 'DELETE' })
            dismiss(); refresh()
          }, 'Entrada eliminada.')}>Eliminar</button>
        </div>
      </div>
    </CredentialModal>}
  </>
}
