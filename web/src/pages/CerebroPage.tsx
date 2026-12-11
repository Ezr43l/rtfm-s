import { Brain, Expand, Minus, Pause, Play, Plus } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { CerebroEngine } from '../components/cerebro/engine'
import { buildModel, passesFilters, type CerebroData, type CerebroFilters, type CerebroModel, type CerebroView } from '../components/cerebro/model'
import { EmptyState, ErrorState, LoadingState, PageHeader } from '../components/Feedback'
import { useAuth } from '../context/AuthContext'
import { useTheme } from '../context/ThemeContext'
import { api } from '../lib/api'
import { hasFullControl } from '../lib/permissions'
import './cerebro.css'

const VIEWS: { id: CerebroView; slug: string; name: string; hint: string; note: string }[] = [
  { id: 'arch', slug: 'archipielago', name: 'Archipiélago', hint: 'Bibliotecas y sus puentes', note: 'Cada biblioteca es una isla; las líneas claras son puentes entre bibliotecas' },
  { id: 'const', slug: 'constelacion', name: 'Constelación', hint: 'Todo el archivo de un vistazo', note: 'Los documentos sin enlaces esperan en el anillo exterior' },
  { id: 'orb', slug: 'orbitas', name: 'Órbitas', hint: 'Un documento y su entorno', note: '' },
]
const VIEW_KEY = 'rtfm-cerebro-vista'
const MOTION_KEY = 'rtfm-cerebro-movimiento'

function stored(key: string) {
  try { return localStorage.getItem(key) } catch { return null }
}
function store(key: string, value: string) {
  try { localStorage.setItem(key, value) } catch { /* Preferencia opcional */ }
}
const viewFromSlug = (slug: string | null) => VIEWS.find(view => view.slug === slug)?.id
const normalise = (text: string) => text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLocaleLowerCase('es')

export function CerebroPage() {
  const [data, setData] = useState<CerebroData>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setError('')
    api<CerebroData>('/cerebro', { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setData(result) })
      .catch(caught => { if (!controller.signal.aborted) setError(caught.message) })
    return () => controller.abort()
  }, [attempt])
  const model = useMemo(() => data && buildModel(data), [data])

  if (error) return <><PageHeader title="Cerebro" /><ErrorState message={error} retry={() => setAttempt(value => value + 1)} /></>
  if (!model) return <><PageHeader title="Cerebro" /><LoadingState label="Uniendo la documentación…" /></>
  if (!model.stats.documents) return <><PageHeader title="Cerebro" /><EmptyState icon={<Brain size={32} />} title="Todavía no hay documentos" description="Cuando haya documentos enlazados entre sí, aquí verás cómo se relacionan." /></>
  return <CerebroCanvas model={model} />
}

function CerebroCanvas({ model }: { model: CerebroModel }) {
  const { session } = useAuth()
  const { theme } = useTheme()
  const [params, setParams] = useSearchParams()
  const linkedDocument = params.get('doc')
  const initialSelection = linkedDocument ? model.byId.get(`doc:${linkedDocument}`) ?? null : null
  const [view, setView] = useState<CerebroView>(() => viewFromSlug(params.get('vista')) ?? (initialSelection !== null ? 'orb' : viewFromSlug(stored(VIEW_KEY)) ?? 'arch'))
  const [motion, setMotion] = useState(() => stored(MOTION_KEY) !== 'no')
  const [filters, setFilters] = useState<CerebroFilters>(() => ({ libraries: new Set(model.libraries.map(library => library.id)), orphans: true, material: false }))
  const [selected, setSelected] = useState<number | null>(initialSelection)
  const [orbit, setOrbit] = useState({ inner: 0, outer: 0 })
  const [query, setQuery] = useState('')
  const canvas = useRef<HTMLCanvasElement>(null)
  const engine = useRef<CerebroEngine | null>(null)
  const materialLinks = hasFullControl(session?.role) && session?.identity_type === 'person'

  useEffect(() => {
    if (!canvas.current) return
    const instance = new CerebroEngine(canvas.current, model, {
      view, filters, motion, selected,
      callbacks: { select: setSelected, orbit: setOrbit },
    })
    engine.current = instance
    return () => { instance.destroy(); engine.current = null }
    // The engine is created once per graph; later changes reach it through the effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model])
  useEffect(() => { engine.current?.setView(view); store(VIEW_KEY, VIEWS.find(item => item.id === view)!.slug) }, [view])
  useEffect(() => { engine.current?.setFilters(filters) }, [filters])
  useEffect(() => { engine.current?.setMotion(motion); store(MOTION_KEY, motion ? 'si' : 'no') }, [motion])
  useEffect(() => {
    const frame = requestAnimationFrame(() => engine.current?.refreshTheme())
    return () => cancelAnimationFrame(frame)
  }, [theme])
  useEffect(() => {
    const next = new URLSearchParams()
    next.set('vista', VIEWS.find(item => item.id === view)!.slug)
    const node = selected === null ? null : model.nodes[selected]
    if (node?.kind === 'doc') next.set('doc', node.id)
    if (next.toString() !== params.toString()) setParams(next, { replace: true })
  }, [view, selected, model, params, setParams])

  const choose = useCallback((index: number) => {
    const node = model.nodes[index]
    if (!passesFilters(model, filters, node)) {
      const next = { ...filters, libraries: new Set(filters.libraries) }
      if (node.kind === 'mat') next.material = true
      else { next.libraries.add(node.lib); if (node.orphan) next.orphans = true }
      engine.current?.setFilters(next)
      setFilters(next)
    }
    setSelected(index)
    engine.current?.select(index, { centre: true })
    setQuery('')
  }, [filters, model])

  const toggleLibrary = (id: string) => setFilters(current => {
    const libraries = new Set(current.libraries)
    if (libraries.has(id) && libraries.size > 1) libraries.delete(id)
    else libraries.add(id)
    return { ...current, libraries }
  })

  const results = useMemo(() => {
    const wanted = normalise(query.trim())
    if (!wanted) return []
    return model.nodes.filter(node => node.kind === 'doc' && normalise(node.title).includes(wanted)).slice(0, 8)
  }, [model, query])

  const current = VIEWS.find(item => item.id === view)!
  const note = view === 'orb'
    ? `Órbita interior: ${orbit.inner} ${orbit.inner === 1 ? 'enlace directo' : 'enlaces directos'} · exterior: ${orbit.outer} a dos pasos`
    : current.note
  const { stats } = model

  return <div className="cerebro-page">
    <PageHeader title="Cerebro" description="Toda la documentación que puedes leer y cómo se enlaza. Elige cómo verla; Cerebro recuerda tu elección." actions={
      <div className="cerebro-views" role="group" aria-label="Forma de ver el Cerebro">
        {VIEWS.map(item => <button key={item.id} type="button" className="cerebro-view" aria-pressed={view === item.id} onClick={() => setView(item.id)}>
          <b>{item.name}</b><small>{item.hint}</small>
        </button>)}
      </div>
    } />
    <p className="cerebro-stats">
      <span><b>{stats.documents}</b> documentos</span>
      <span><b>{stats.links}</b> enlaces</span>
      <span><b>{stats.orphans}</b> sin enlaces</span>
      {model.hasMaterial && <span><b>{stats.citing}</b> citan material</span>}
      <span><b>{stats.libraries}</b> {stats.libraries === 1 ? 'biblioteca' : 'bibliotecas'}</span>
    </p>
    <div className="cerebro-stage">
      <div className="cerebro-figure">
        <canvas ref={canvas} role="img" aria-label={`Cerebro en vista ${current.name}: ${stats.documents} documentos y ${stats.links} enlaces. El panel lateral permite recorrerlos.`} />
        <p className="cerebro-note">{note}</p>
        <div className="cerebro-controls">
          <button type="button" className="icon-button" onClick={() => setMotion(value => !value)} aria-pressed={motion} title={motion ? 'Detener el movimiento' : 'Activar el movimiento'} aria-label={motion ? 'Detener el movimiento' : 'Activar el movimiento'}>{motion ? <Pause size={16} /> : <Play size={16} />}</button>
          <button type="button" className="icon-button" onClick={() => engine.current?.zoomBy(1.4)} title="Acercar" aria-label="Acercar"><Plus size={16} /></button>
          <button type="button" className="icon-button" onClick={() => engine.current?.zoomBy(1 / 1.4)} title="Alejar" aria-label="Alejar"><Minus size={16} /></button>
          <button type="button" className="icon-button" onClick={() => engine.current?.fit(true)} title="Encajar" aria-label="Encajar"><Expand size={16} /></button>
        </div>
      </div>
      <aside className="cerebro-side">
        <section className="cerebro-card">
          <label className="field"><span>Buscar un documento</span><input type="search" value={query} onChange={event => setQuery(event.target.value)} autoComplete="off" /></label>
          {query.trim() && <ul className="cerebro-list">{results.length ? results.map(node => <NodeItem key={node.i} model={model} index={node.i} onChoose={choose} />) : <li className="muted">Sin coincidencias</li>}</ul>}
        </section>
        <section className="cerebro-card" aria-live="polite">
          <Selection model={model} selected={selected} view={view} materialLinks={materialLinks} showMaterial={filters.material} onChoose={choose} onOrbit={() => setView('orb')} />
        </section>
        <section className="cerebro-card">
          <h2>Bibliotecas</h2>
          <div className="cerebro-chips">
            {model.libraries.map(library => <button key={library.id} type="button" className="cerebro-chip" aria-pressed={filters.libraries.has(library.id)} onClick={() => toggleLibrary(library.id)}>
              <span className={`cerebro-dot tone-${library.tone}`} />{library.name}<i>{library.count}</i>
            </button>)}
          </div>
          <label className="cerebro-toggle"><input type="checkbox" checked={filters.orphans} onChange={event => setFilters(current => ({ ...current, orphans: event.target.checked }))} /> Documentos sin enlaces</label>
          {model.hasMaterial && <label className="cerebro-toggle"><input type="checkbox" checked={filters.material} onChange={event => setFilters(current => ({ ...current, material: event.target.checked }))} /> Material citado (solo nombres)</label>}
        </section>
      </aside>
    </div>
  </div>
}

function NodeItem({ model, index, onChoose }: { model: CerebroModel; index: number; onChoose: (index: number) => void }) {
  const node = model.nodes[index]
  const tone = model.libraries.find(library => library.id === node.lib)?.tone
  return <li><button type="button" onClick={() => onChoose(index)}>
    <span className={node.kind === 'mat' ? 'cerebro-diamond' : `cerebro-dot tone-${tone}`} /><span>{node.title}</span>
  </button></li>
}

function Selection({ model, selected, view, materialLinks, showMaterial, onChoose, onOrbit }: {
  model: CerebroModel; selected: number | null; view: CerebroView; materialLinks: boolean; showMaterial: boolean
  onChoose: (index: number) => void; onOrbit: () => void
}) {
  if (selected === null) return <>
    <h2>Los más conectados</h2>
    <ul className="cerebro-list">{model.hubs.slice(0, 7).map(index => <NodeItem key={index} model={model} index={index} onChoose={onChoose} />)}</ul>
    <p className="muted cerebro-hint">Pulsa una bolita para ver sus enlaces. Puedes arrastrarlas.</p>
  </>
  const node = model.nodes[selected]
  if (node.kind === 'mat') {
    const users = [...model.material[selected]]
    return <>
      <p className="cerebro-meta"><span className="cerebro-diamond" />Material</p>
      <h3>{node.title}</h3>
      <p className="muted">Lo {users.length === 1 ? 'cita 1 documento' : `citan ${users.length} documentos`}</p>
      <ul className="cerebro-list">{users.map(index => <NodeItem key={index} model={model} index={index} onChoose={onChoose} />)}</ul>
      {materialLinks && node.scope && <div className="cerebro-actions"><Link className="button secondary small" to={`/custody/${node.scope}/${node.id}`}>Abrir en Material</Link></div>}
    </>
  }
  const library = model.libraries.find(item => item.id === node.lib)
  const out = [...model.out[selected]], inn = [...model.inn[selected]], cited = [...model.material[selected]]
  return <>
    <p className="cerebro-meta"><span className={`cerebro-dot tone-${library?.tone}`} />{library?.name}{node.orphan && ' · sin enlaces'}</p>
    <h3>{node.title}</h3>
    <dl className="cerebro-counts">
      <div><dt>enlaza a</dt><dd>{out.length}</dd></div>
      <div><dt>le enlazan</dt><dd>{inn.length}</dd></div>
      {model.hasMaterial && <div><dt>material</dt><dd>{cited.length}</dd></div>}
    </dl>
    {out.length > 0 && <><h4>Enlaza a</h4><ul className="cerebro-list">{out.map(index => <NodeItem key={index} model={model} index={index} onChoose={onChoose} />)}</ul></>}
    {inn.length > 0 && <><h4>Le enlazan</h4><ul className="cerebro-list">{inn.map(index => <NodeItem key={index} model={model} index={index} onChoose={onChoose} />)}</ul></>}
    {cited.length > 0 && showMaterial && <><h4>Material citado</h4><ul className="cerebro-list">{cited.map(index => <NodeItem key={index} model={model} index={index} onChoose={onChoose} />)}</ul></>}
    {node.orphan && <p className="muted cerebro-hint">Ningún documento lo enlaza ni enlaza a otros. Puedes enlazarlo desde un índice o archivarlo.</p>}
    <div className="cerebro-actions">
      <Link className="button primary small" to={`/documents/${node.id}`}>Abrir documento</Link>
      {view !== 'orb' && <button type="button" className="button secondary small" onClick={onOrbit}>Ver en Órbitas</button>}
    </div>
  </>
}
