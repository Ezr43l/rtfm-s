import { ArrowLeft, ArrowRight, Check, ListChecks, RotateCcw } from 'lucide-react'
import { useRef, useState } from 'react'
import { useAuth } from '../context/AuthContext'
import type { manualStructure } from '../lib/documentStructure'
import { initialProgress, readManualProgress, writeManualProgress, type ManualProgress } from '../lib/manuals'
import type { DocumentMeta } from '../types'
import { MarkdownRenderer } from './MarkdownRenderer'
import { ReadingIndex } from './ReadingIndex'

export function ManualReader({ document, manual, mayUseMaterial, showDiagram }: {
  document: DocumentMeta
  manual: ReturnType<typeof manualStructure>
  mayUseMaterial: boolean
  showDiagram: (definition: string) => void
}) {
  const { session } = useAuth()
  const user = session?.user_id
  const stepCount = manual.steps.length
  const [progress, setProgress] = useState<ManualProgress>(() => {
    const saved = readManualProgress(user, document) ?? initialProgress
    const checked = saved.checked.filter(step => step < stepCount)
    return { page: Math.min(saved.page, stepCount - 1), checked, completed: saved.completed && checked.length === stepCount }
  })
  const [storageError, setStorageError] = useState(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const step = manual.steps[progress.page]
  const checked = progress.checked.includes(progress.page)

  function update(next: ManualProgress) {
    setProgress(next)
    setStorageError(!writeManualProgress(user, document, next))
  }
  function changePage(page: number) {
    update({ ...progress, page })
    requestAnimationFrame(() => heading.current?.focus())
  }
  function toggleStep() {
    update({
      ...progress,
      completed: false,
      checked: checked ? progress.checked.filter(item => item !== progress.page) : [...progress.checked, progress.page],
    })
  }
  function restart() {
    if (!window.confirm('¿Empezar una nueva ejecución? Se borrarán las comprobaciones guardadas de esta revisión en este navegador.')) return
    update(initialProgress)
    requestAnimationFrame(() => heading.current?.focus())
  }

  return <div className="manual-workspace">
    <ReadingIndex label="Pasos del manual" manual>
      <ol>{manual.steps.map((item, index) => <li key={index}>
        <button type="button" aria-current={index === progress.page ? 'step' : undefined} onClick={() => changePage(index)}>
          <span>{index + 1}</span><span>{item.title}</span>
          {progress.checked.includes(index) && <Check size={16} aria-label="Comprobado" />}
        </button>
      </li>)}</ol>
    </ReadingIndex>
    <section className="manual-paper" aria-label="Página del manual">
      <header className="manual-paper-status">
        <span>Página {progress.page + 1} de {stepCount}</span>
        <label><span>{progress.checked.length} de {stepCount} pasos comprobados</span>
          <progress value={progress.checked.length} max={stepCount} aria-label="Progreso del manual" />
        </label>
      </header>
      {progress.page === 0 && manual.introduction && <details className="manual-introduction">
        <summary>Antes de empezar</summary>
        <MarkdownRenderer content={manual.introduction} structure={manual.introStructure} interactiveMaterial={mayUseMaterial} onExpandDiagram={showDiagram} />
      </details>}
      <div className="manual-step" key={progress.page}>
        <h2 ref={heading} tabIndex={-1}>{step.title}</h2>
        <MarkdownRenderer content={step.body} interactiveMaterial={mayUseMaterial} onExpandDiagram={showDiagram} copyCode />
      </div>
      {progress.completed && <p className="manual-completed" role="status"><Check size={17} /> Manual completado</p>}
      <footer className="manual-controls">
        <button type="button" className="button secondary" onClick={() => changePage(progress.page - 1)} disabled={progress.page === 0}>
          <ArrowLeft size={16} /> Anterior
        </button>
        <button type="button" className="button secondary" aria-pressed={checked} onClick={toggleStep}>
          <Check size={16} /> {checked ? 'Paso comprobado' : 'Marcar como comprobado'}
        </button>
        {progress.checked.length === stepCount && !progress.completed
          ? <button type="button" className="button primary" onClick={() => update({ ...progress, completed: true })}>Finalizar manual</button>
          : <button type="button" className="button primary" onClick={() => changePage(progress.page + 1)} disabled={progress.page === stepCount - 1}>
            Siguiente <ArrowRight size={16} />
          </button>}
      </footer>
      {storageError && <p className="form-error" role="alert">Este navegador no ha podido guardar el progreso.</p>}
    </section>
    <aside className="manual-trail" aria-label="Seguimiento del manual">
      <h2><ListChecks size={17} /> Comprobaciones</h2>
      {progress.checked.length ? <ul>
        {[...progress.checked].reverse().map(index => <li key={index}><Check size={15} />{manual.steps[index].title}</li>)}
      </ul> : <p>Aún no has marcado ningún paso.</p>}
      <p className="muted">Progreso de esta revisión en este navegador.</p>
      {(progress.page > 0 || progress.checked.length > 0) && <button className="button ghost small" type="button" onClick={restart}>
        <RotateCcw size={15} /> Empezar de nuevo
      </button>}
    </aside>
  </div>
}
