import { useEffect, useState } from 'react'
import { api } from '../../lib/api'
import { ErrorState, LoadingState } from '../Feedback'
import { CredentialModal } from './CredentialModal'
import { credentialTypes, normalizeCredentialSearch, type Entry } from './model'

export function CredentialLinkPicker({ onClose, onSelect }: { onClose: () => void; onSelect: (entry: Entry) => void }) {
  const [entries, setEntries] = useState<Entry[]>()
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    api<{ items: Entry[] }>('/custody/entries', { signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) setEntries(result.items)
    }).catch(error => { if (!controller.signal.aborted) setError(error.message) })
    return () => controller.abort()
  }, [revision])

  const search = normalizeCredentialSearch(query.trim())
  const matches = entries?.filter(entry => [entry.name, credentialTypes[entry.kind].singular, ...entry.services]
    .some(term => normalizeCredentialSearch(term).includes(search)))
  return <CredentialModal title="Vincular credencial o certificado" onClose={onClose}>
    <div className="modal-body form-stack">
      <label className="field"><span>Buscar por nombre, tipo o servicio</span>
        <input type="search" value={query} onChange={event => setQuery(event.target.value)} />
      </label>
      {error ? <ErrorState message={error} retry={() => { setError(''); setRevision(value => value + 1) }} /> : !matches
        ? <LoadingState label="Buscando material…" />
        : matches.length ? <ul className="material-picker-results">
          {matches.map(entry => {
            const type = credentialTypes[entry.kind]
            return <li key={entry.id}><button type="button" className="button ghost" onClick={() => onSelect(entry)}>
              <type.icon size={18} aria-hidden />
              <span><strong>{entry.name}</strong><small>{[type.singular, ...entry.services].join(' · ')}</small></span>
            </button></li>
          })}
        </ul> : <p className="material-picker-empty" role="status">{entries?.length ? 'No hay coincidencias.' : 'Todavía no hay credenciales ni certificados disponibles.'}</p>}
    </div>
  </CredentialModal>
}
