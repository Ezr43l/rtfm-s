import { useEffect, useState, type FormEvent } from 'react'
import { api, jsonBody } from '../../lib/api'
import { LoadingState } from '../Feedback'
import { CredentialModal } from './CredentialModal'
import { PasswordValueField } from './PasswordValueField'
import { credentialTypes, endpoint, type Client, type Entry, type Kind } from './model'

type EntryForm = { mode: 'create' } | { mode: 'details' | 'value' | 'access'; entry: Entry }

const formTitles = {
  details: 'Editar datos',
  value: 'Cambiar valor',
  access: 'Permisos de uso',
}

function encode(bytes: Uint8Array): string {
  if (!bytes.length || bytes.length > 256 * 1024) throw new Error('El valor debe ocupar entre 1 byte y 256 KiB.')
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

function selectedFile(data: FormData, name: string): File | undefined {
  const file = data.get(name)
  return file instanceof File && file.name ? file : undefined
}

async function encodeFile(file: File): Promise<string> {
  if (file.size > 256 * 1024) throw new Error('El archivo supera 256 KiB.')
  return encode(new Uint8Array(await file.arrayBuffer()))
}

function parseServices(data: FormData): string[] {
  return String(data.get('services') || '').split(',').map(name => name.trim()).filter(Boolean)
}

const failure = (error: unknown) => error instanceof Error ? error.message : 'La operación no se pudo completar.'

export function EntryDialog({ form, certificates, onDismiss, onSaved }: {
  form: EntryForm
  certificates: boolean
  onDismiss: () => void
  onSaved: () => void
}) {
  const entry = form.mode !== 'create' ? form.entry : undefined
  const [kind, setKind] = useState<Kind>(entry?.kind ?? (certificates ? 'certificate' : 'token'))
  const [inputMethod, setInputMethod] = useState<'text' | 'file'>(entry?.kind === 'file' ? 'file' : 'text')
  const [error, setError] = useState('')
  const [clients, setClients] = useState<Client[]>()
  const [loadingClients, setLoadingClients] = useState(false)
  const [retry, setRetry] = useState(0)
  const [busy, setBusy] = useState(false)
  const [removeKey, setRemoveKey] = useState(false)
  const [allowedClients, setAllowedClients] = useState(() => new Set(entry?.api_clients ?? []))
  const [privateClients, setPrivateClients] = useState(() => new Set(entry?.api_private_key_clients ?? []))

  useEffect(() => {
    if (form.mode !== 'access' || !entry) return
    const controller = new AbortController()
    setLoadingClients(true); setError('')
    api<{ items: Client[] }>(`${endpoint(entry)}/clients`, { signal: controller.signal }).then(result => {
      setClients(result.items)
    }).catch(caught => { if (!controller.signal.aborted) setError(failure(caught)) }).finally(() => {
      if (!controller.signal.aborted) setLoadingClients(false)
    })
    return () => controller.abort()
  }, [form.mode, entry, retry])

  const showDetails = form.mode === 'create' || form.mode === 'details'
  const showLogin = showDetails && (kind === 'password' || Boolean(entry?.username || entry?.url))
  const showValue = form.mode === 'create' || form.mode === 'value'
  const certificate = kind === 'certificate'
  const canChooseMethod = kind === 'file' || kind === 'ssh'
  const uploadValue = certificate || (canChooseMethod && inputMethod === 'file')
  const title = form.mode === 'create'
    ? (certificates ? 'Importar certificado' : 'Añadir credencial')
    : formTitles[form.mode]

  function toggleClient(id: string, checked: boolean) {
    setAllowedClients(previous => {
      const updated = new Set(previous)
      if (checked) updated.add(id)
      else updated.delete(id)
      return updated
    })
    if (!checked) setPrivateClients(previous => {
      const updated = new Set(previous)
      updated.delete(id)
      return updated
    })
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const element = event.currentTarget
    const data = new FormData(element)
    const login = showLogin ? {
      username: String(data.get('username') || '').trim() || null,
      url: String(data.get('url') || '').trim() || null,
    } : {}
    for (const input of element.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input[name="value"], input[type="file"], textarea[name="value"]')) input.value = ''
    setError(''); setBusy(true)
    try {
      if (form.mode === 'access' && entry && clients) {
        const eligible = clients.map(client => client.id)
        await api(`${endpoint(entry)}/access`, { method: 'PATCH', ...jsonBody({
          api_clients: eligible.filter(id => allowedClients.has(id)),
          api_private_key_clients: eligible.filter(id => privateClients.has(id)),
        }) })
      } else if (form.mode === 'details' && entry) {
        await api(`${endpoint(entry)}/details`, { method: 'PATCH', ...jsonBody({
          name: data.get('name'),
          kind,
          services: parseServices(data),
          filename: String(data.get('filename') || '').trim() || null,
          notes: String(data.get('notes') || '').trim() || null,
          catalog_status: data.get('catalog_status'),
          review_note: String(data.get('review_note') || '').trim() || null,
          ...login,
        }) })
      } else if (showValue) {
        const file = uploadValue ? selectedFile(data, 'file') : undefined
        const privateKey = certificate && !removeKey ? selectedFile(data, 'private_key') : undefined
        const text = uploadValue ? '' : String(data.get('value') ?? '')
        const value = file ? await encodeFile(file) : encode(new TextEncoder().encode(text))
        const body = {
          value,
          filename: file?.name,
          private_key: removeKey ? null : privateKey && await encodeFile(privateKey),
        }
        if (form.mode === 'create') {
          await api('/custody/entries', { method: 'POST', ...jsonBody({
            name: data.get('name'), kind, services: parseServices(data),
            notes: String(data.get('notes') || '').trim() || null, ...login, ...body,
          }) })
        } else if (entry) {
          await api(`${endpoint(entry)}/value`, { method: 'PUT', ...jsonBody(body) })
        }
      } else {
        return
      }
      onSaved()
    } catch (caught) {
      setError(failure(caught))
    } finally {
      setBusy(false)
    }
  }

  return <CredentialModal title={title} busy={busy} onClose={onDismiss}>
    <form className="modal-body form-stack" onSubmit={submit} autoComplete="off">
      {entry && <p className="credential-dialog-context">{entry.name}</p>}
      {error && <div role="alert" className="form-error">{error}
        {form.mode === 'access' && !clients && <button className="button secondary" type="button" onClick={() => setRetry(value => value + 1)}>Reintentar</button>}
      </div>}
      <fieldset className="credential-form-fields" disabled={busy}>
        {showDetails && <>
          <label className="field"><span>Nombre</span><input name="name" required maxLength={160} defaultValue={entry?.name} /></label>
          {!certificate && <label className="field"><span>Tipo</span><select value={kind} onChange={event => {
            const selected = event.target.value as Kind
            setKind(selected); setInputMethod(selected === 'file' ? 'file' : 'text')
          }}>
            {Object.entries(credentialTypes).filter(([value]) => value !== 'certificate').map(([value, type]) =>
              <option key={value} value={value}>{value === 'password' ? 'Contraseña / inicio de sesión' : type.singular}</option>)}
          </select></label>}
          <label className="field"><span>Servicios <small>(opcional)</small></span>
            <input name="services" defaultValue={entry?.services.join(', ')} aria-describedby="credential-service-help" />
            <small id="credential-service-help">Separa varios servicios con comas.</small>
          </label>
        </>}
        {showLogin && <div className="credential-login-form">
          <label className="field"><span>Usuario <small>(opcional)</small></span>
            <input name="username" maxLength={320} autoComplete="off" spellCheck={false} autoCorrect="off"
              autoCapitalize="off" defaultValue={entry?.username ?? ''} />
          </label>
          <label className="field"><span>URL de inicio de sesión <small>(opcional)</small></span>
            <input name="url" type="url" maxLength={2048} spellCheck={false} placeholder="https://"
              defaultValue={entry?.url ?? ''} />
          </label>
        </div>}
        {form.mode === 'details' && entry && <>
          <label className="field"><span>Nombre de descarga <small>(opcional)</small></span>
            <input name="filename" maxLength={180} defaultValue={entry.filename ?? ''} />
          </label>
          <label className="field"><span>Estado en el catálogo</span>
            <select name="catalog_status" defaultValue={entry.catalog_status}>
              <option value="active">Visible</option>
              <option value="review">Por revisar</option>
              <option value="archived">Archivada</option>
            </select>
          </label>
          <label className="field"><span>Nota de revisión <small>(opcional)</small></span>
            <textarea name="review_note" rows={2} maxLength={400} defaultValue={entry.review_note ?? ''} />
          </label>
        </>}
        {showValue && <>
          {canChooseMethod && <label className="field"><span>Origen del valor</span>
            <select value={inputMethod} onChange={event => setInputMethod(event.target.value as 'text' | 'file')}>
              <option value="text">Pegar texto</option><option value="file">Importar archivo</option>
            </select>
          </label>}
          {uploadValue ? <label className="field"><span>{certificate ? 'Certificado y cadena PEM' : 'Archivo del valor'}</span>
            <input name="file" type="file" required />
          </label> : canChooseMethod
            ? <label className="field"><span>Valor</span><textarea name="value" rows={4} required spellCheck={false} autoCorrect="off" autoCapitalize="off" /></label>
            : kind === 'password' ? <PasswordValueField />
              : <label className="field"><span>Valor</span><input name="value" required type="password" autoComplete="new-password" /></label>}
          {certificate && <>
            <label className="field"><span>{entry?.has_private_key ? 'Nueva clave privada PEM (opcional)' : 'Clave privada PEM (opcional)'}</span>
              <input name="private_key" type="file" disabled={removeKey} />
              {entry?.has_private_key && !removeKey && <small>Si no adjuntas una clave, se conserva la actual.</small>}
            </label>
            {entry?.has_private_key && <label className="credential-check">
              <input type="checkbox" checked={removeKey} onChange={event => setRemoveKey(event.target.checked)} />
              <span>Quitar la clave privada de esta entrada</span>
            </label>}
          </>}
        </>}
        {showDetails && <label className="field"><span>Notas <small>(opcional)</small></span>
          <textarea name="notes" rows={3} maxLength={4000} defaultValue={entry?.notes ?? ''}
            placeholder="Cuándo usar esta entrada o qué sistema la necesita" />
        </label>}
        {form.mode === 'access' && <>
          {loadingClients && <LoadingState label="Cargando clientes API…" />}
          {clients?.length === 0 && <p className="field-help">No hay clientes API disponibles para esta entrada.</p>}
          {!!clients?.length && <fieldset className="credential-client-list">
            <legend>Clientes API autorizados para esta entrada</legend>
            {clients.map(client => <div key={client.id}>
              <label className="credential-check">
                <input type="checkbox" checked={allowedClients.has(client.id)} onChange={event => toggleClient(client.id, event.target.checked)} />
                <span>{client.name}</span>
              </label>
              {entry?.has_private_key && <label className="credential-check credential-private-grant">
                <input type="checkbox" checked={privateClients.has(client.id)} disabled={!allowedClients.has(client.id)} onChange={event => {
                  const checked = event.target.checked
                  setPrivateClients(previous => {
                    const updated = new Set(previous)
                    if (checked) updated.add(client.id)
                    else updated.delete(client.id)
                    return updated
                  })
                }} />
                <span>Puede usar también la clave privada</span>
              </label>}
            </div>)}
          </fieldset>}
        </>}
      </fieldset>
      <div className="modal-actions">
        <button type="button" className="button secondary" disabled={busy} onClick={onDismiss}>Cancelar</button>
        <button type="submit" className="button primary"
          disabled={busy || (form.mode === 'access' && !clients?.length)}>{busy ? 'Guardando…' : 'Guardar'}</button>
      </div>
    </form>
  </CredentialModal>
}
