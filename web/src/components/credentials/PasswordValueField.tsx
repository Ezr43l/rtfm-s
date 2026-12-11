import { Eye, EyeOff, RefreshCw } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { generatePassword, passwordLength, type PasswordGroup } from '../../lib/password'

const options: [PasswordGroup, string][] = [
  ['uppercase', 'Mayúsculas'],
  ['lowercase', 'Minúsculas'],
  ['digits', 'Números'],
  ['symbols', 'Símbolos'],
]

export function PasswordValueField() {
  const password = useRef<HTMLInputElement>(null)
  const [visible, setVisible] = useState(false)
  const [generator, setGenerator] = useState(false)
  const [length, setLength] = useState(String(passwordLength.initial))
  const [groups, setGroups] = useState(() => new Set(options.map(([group]) => group)))
  const [excludeSimilar, setExcludeSimilar] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    if (!visible) return
    const hide = () => setVisible(false)
    const hideWhenAway = () => { if (document.hidden) hide() }
    const timer = window.setTimeout(hide, 45_000)
    document.addEventListener('visibilitychange', hideWhenAway)
    window.addEventListener('beforeprint', hide)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', hideWhenAway)
      window.removeEventListener('beforeprint', hide)
    }
  }, [visible])

  function generate() {
    if (!password.current) return
    setError(''); setNotice('')
    try {
      password.current.value = generatePassword(Number(length), groups, excludeSimilar)
      setVisible(false)
      setNotice('Contraseña generada.')
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No se pudo generar la contraseña.')
    }
  }

  return <div className="credential-password">
    <div className="credential-password-row">
      <label className="field"><span>Contraseña</span>
        <input ref={password} name="value" required type={visible ? 'text' : 'password'} autoComplete="new-password"
          spellCheck={false} autoCorrect="off" autoCapitalize="off" onChange={() => { setNotice(''); setError('') }} />
      </label>
      <button type="button" className="icon-button" aria-label={visible ? 'Ocultar contraseña' : 'Mostrar contraseña'}
        title={visible ? 'Ocultar contraseña' : 'Mostrar contraseña'} onClick={() => setVisible(value => !value)}>
        {visible ? <EyeOff size={17} /> : <Eye size={17} />}
      </button>
    </div>
    <button type="button" className="button ghost credential-password-toggle" aria-expanded={generator}
      onClick={() => { setGenerator(value => !value); setError('') }}><RefreshCw size={16} /> Generar contraseña</button>
    {generator && <fieldset className="credential-generator">
      <legend>Opciones de generación</legend>
      <label className="field credential-generator-length"><span>Longitud</span>
        <input type="text" inputMode="numeric" maxLength={3} value={length}
          onChange={event => { setLength(event.target.value); setError('') }} onKeyDown={event => {
            if (event.key === 'Enter') { event.preventDefault(); generate() }
          }} />
      </label>
      <div className="credential-generator-options">
        {options.map(([group, label]) => <label key={group} className="credential-check">
          <input type="checkbox" checked={groups.has(group)} onChange={event => {
            const next = new Set(groups)
            if (event.target.checked) next.add(group)
            else next.delete(group)
            setGroups(next); setError('')
          }} /> {label}
        </label>)}
      </div>
      <label className="credential-check">
        <input type="checkbox" checked={excludeSimilar} onChange={event => setExcludeSimilar(event.target.checked)} />
        Excluir caracteres parecidos (0/O, 1/l/I)
      </label>
      <button type="button" className="button secondary" onClick={generate}>Generar y usar</button>
      {error && <div role="alert" className="form-error">{error}</div>}
    </fieldset>}
    {notice && <small className="credential-password-notice" role="status">{notice}</small>}
  </div>
}
