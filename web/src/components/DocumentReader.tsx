import { ArrowUpRight, BookOpen, FileText, FolderOpen, KeyRound, Maximize2, Workflow } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { api, formatDate } from '../lib/api'
import { documentStructure, manualStructure } from '../lib/documentStructure'
import { isManual, manualUrl } from '../lib/manuals'
import type { DocumentRecord, Library } from '../types'
import { FavoriteButton } from './FavoriteButton'
import { ManualReader } from './ManualReader'
import { MarkdownRenderer } from './MarkdownRenderer'
import { MermaidDiagram } from './MermaidDiagram'
import { Modal } from './Modal'
import { ReadingIndex } from './ReadingIndex'
import { DocumentMaterialLink } from './credentials/DocumentMaterialLink'

const stateLabels = { active: 'Activo', archived: 'Archivado', deleted: 'En papelera' }

export function DocumentReader({ record, libraryPath, mayUseMaterial, printableRef, manualView, actions }: {
  record: DocumentRecord
  libraryPath: string
  mayUseMaterial: boolean
  manualView: boolean
  actions: ReactNode
  printableRef: RefObject<HTMLElement | null>
}) {
  const { meta, content } = record
  const location = useLocation()
  const [libraryName, setLibraryName] = useState('')
  const [activeSection, setActiveSection] = useState('')
  const [expandedDiagram, setExpandedDiagram] = useState<string>()
  const selectedPosition = useRef<number | null>(null)
  const structure = useMemo(() => documentStructure(content || '', meta.title), [content, meta.title])
  const { introduction, sections, diagram } = structure
  const tagged = isManual(meta.tags)
  const visibleTags = meta.tags.filter(tag => !isManual([tag]))
  const manual = useMemo(() => tagged ? manualStructure(content || '', meta.title) : null, [tagged, content, meta.title])
  const showManual = Boolean(manualView && manual?.steps.length)
  const docPath = `/documents/${meta.id}`
  const resources = sections.find(item => item.id === activeSection)?.resources ?? introduction
  const hasResources = mayUseMaterial && (introduction.length > 0 || sections.some(item => item.resources.length > 0))
  const showResources = mayUseMaterial && resources.length > 0

  useEffect(() => {
    if (!meta.library_id) return
    const controller = new AbortController()
    api<Library>(`/libraries/${meta.library_id}`, { signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) setLibraryName(result.name)
    }).catch(() => {})
    return () => controller.abort()
  }, [meta.library_id])

  useEffect(() => {
    if (showManual || !sections.length) return
    let frame = 0
    const update = () => {
      if (selectedPosition.current === window.scrollY) return
      selectedPosition.current = null
      const cutoff = Math.min(290, window.innerHeight * .42)
      let section = introduction.length ? '' : sections[0].id
      for (const candidate of sections) {
        const heading = document.getElementById(candidate.id)
        if (heading && heading.getBoundingClientRect().top <= cutoff) section = candidate.id
      }
      setActiveSection(section)
    }
    const scroll = () => {
      window.cancelAnimationFrame(frame)
      frame = window.requestAnimationFrame(update)
    }
    const hash = window.location.hash.slice(1)
    if (hash) {
      try {
        const id = decodeURIComponent(hash)
        if (sections.some(section => section.id === id)) {
          document.getElementById(id)?.scrollIntoView()
          selectedPosition.current = window.scrollY
          setActiveSection(id)
        }
      } catch {
        // A malformed hash cannot select a heading.
      }
    }
    update()
    window.addEventListener('scroll', scroll, { passive: true })
    window.addEventListener('resize', scroll)
    return () => {
      window.cancelAnimationFrame(frame)
      window.removeEventListener('scroll', scroll)
      window.removeEventListener('resize', scroll)
    }
  }, [introduction.length, sections, showManual])

  return <article className="document-view workbench-reader" ref={printableRef}>
    <header className="document-header workbench-reader-header">
      <div className="reader-breadcrumb"><FolderOpen size={16} aria-hidden="true" /><Link to={libraryPath}>{libraryName || 'Bibliotecas'}</Link></div>
      <div className="reader-headline">
        <div className="document-heading">
          <h1>{meta.title}</h1>
          {meta.summary && <p>{meta.summary}</p>}
        </div>
        {actions}
      </div>
      <div className="reader-details">
        <div className="reader-meta">
          <FavoriteButton document={meta} showLabel />
          <time dateTime={meta.updated_at}>Actualizado {formatDate(meta.updated_at, false)}</time>
          {meta.status !== 'active' && <span className={`status-badge ${meta.status}`}>{stateLabels[meta.status]}</span>}
        </div>
        {visibleTags.length > 0 && <div className="tag-row">{visibleTags.map(tag =>
          <Link className="tag" key={tag} to={`/search?q=${encodeURIComponent(tag)}`}>{tag}</Link>)}</div>}
      </div>
    </header>
    {tagged && <nav className="reader-modes" aria-label="Modo de lectura">
      <Link to={docPath} state={location.state} aria-current={!showManual ? 'page' : undefined}><FileText size={17} /> Documento</Link>
      {Boolean(manual?.steps.length) && <Link to={manualUrl(meta.id)} state={location.state}
        aria-current={showManual ? 'page' : undefined}><BookOpen size={17} /> Paso a paso</Link>}
      {!manual?.steps.length && <span>Añade encabezados de nivel 2 o una lista numerada para preparar el paso a paso.</span>}
    </nav>}
    {showManual && manual ? <ManualReader
      key={`${meta.id}:${meta.version.node}:${meta.version.clock}:${meta.version.timestamp}`}
      document={meta} manual={manual} mayUseMaterial={mayUseMaterial} showDiagram={setExpandedDiagram} />
      : <div className={`reader-layout${sections.length ? ' has-index' : ''}${diagram || hasResources || manual?.steps.length ? ' has-context' : ''}`}>
        {sections.length > 0 && <ReadingIndex label="En este documento">
          {sections.map(section => <a key={section.id} href={`#${encodeURIComponent(section.id)}`}
            aria-current={section.id === activeSection ? 'location' : undefined} data-level={section.level}
            onClick={event => {
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
              const heading = document.getElementById(section.id)
              if (!heading) return
              event.preventDefault()
              heading.scrollIntoView()
              heading.focus({ preventScroll: true })
              selectedPosition.current = window.scrollY
              setActiveSection(section.id)
            }}>{section.text}</a>)}
        </ReadingIndex>}
        <div className="reader-paper">
          <MarkdownRenderer content={content || ''} interactiveMaterial={mayUseMaterial} structure={structure} onExpandDiagram={setExpandedDiagram} />
        </div>
        {(diagram || hasResources || Boolean(manual?.steps.length)) && <aside className="reader-context" aria-label="Referencias del documento">
          {Boolean(manual?.steps.length) && <div className="reader-panel reader-guide">
            <h2><BookOpen size={17} aria-hidden="true" /> Manual guiado</h2><p>{manual?.steps.length} {manual?.steps.length === 1 ? 'página' : 'páginas'}</p>
            <Link className="text-link" state={location.state} to={manualUrl(meta.id)}>Abrir paso a paso <ArrowUpRight size={16} /></Link>
          </div>}
          {diagram && <section className="reader-panel reader-diagram" aria-label="Vista previa del diagrama">
            <h2><Workflow size={17} aria-hidden="true" /> Diagrama</h2>
            <MermaidDiagram definition={diagram} controls={false} />
            <button type="button" className="button secondary small" onClick={() => setExpandedDiagram(diagram)} aria-label="Ampliar el diagrama de portada">
              <Maximize2 size={16} /> Ampliar
            </button>
          </section>}
          {showResources && <aside className="reader-panel reader-resources" aria-label="Accesos de esta sección">
            <h2><KeyRound size={17} /> Accesos de esta sección</h2>
            <ul>{resources.map(item => <li key={item.path}>
              <DocumentMaterialLink path={item.path}><a href={item.path}>{item.label} <ArrowUpRight size={13} /></a></DocumentMaterialLink>
            </li>)}</ul>
          </aside>}
        </aside>}
      </div>}
    {expandedDiagram && <Modal title="Diagrama del documento" size="large" onClose={() => setExpandedDiagram(undefined)}>
      <div className="reader-diagram-zoom"><MermaidDiagram definition={expandedDiagram} /></div>
    </Modal>}
  </article>
}
