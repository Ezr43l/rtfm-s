import { ArrowRight, ArrowUpRight, BookOpen, CircleCheck, FileText, Play, RefreshCw } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { expires, endpoint, type Entry } from '../components/credentials/model'
import { ErrorState, LoadingState, PageHeader } from '../components/Feedback'
import { ActivityRiver, auditToEvent, documentToEvent, ExpiryTimeline, NodeStrip } from '../components/pulse/Pulse'
import { useAuth } from '../context/AuthContext'
import { api, formatDate, relativeDate } from '../lib/api'
import { listManuals, manualUrl, readManualProgress } from '../lib/manuals'
import { hasFullControl } from '../lib/permissions'
import type { AuditEvent, DocumentMeta, SystemStatus } from '../types'

interface Dashboard {
  status: SystemStatus
  counts: { libraries: number; categories: number; documents: number }
  recent_documents: DocumentMeta[]
  recent_activity: AuditEvent[]
}

type WorkItem = {
  id: string
  state: 'pending' | 'started' | 'changed'
  title: string
  summary: string
  detail: string
  time?: string
  source: string
  to: string
  action: string
  documentUrl?: string
}


function workItems(status: SystemStatus, certificates: Entry[], manuals: DocumentMeta[], userId?: string | null) {
  const items: WorkItem[] = []
  const connector = status.floating_ip_connector
  const cluster = '/administration/cluster'
  if (connector.state === 'degraded' || connector.state === 'unknown') items.push({
    id: 'connector', state: 'pending', title: 'Revisar el conector de IP flotante',
    summary: connector.state === 'degraded' ? 'Conector degradado' : 'Estado sin verificar',
    detail: 'Consulta la última comprobación del conector y el rol del nodo antes de intervenir.',
    time: connector.last_attempt_at || undefined, source: status.node, to: cluster, action: 'Consultar nodos',
  })
  for (const peer of status.peers_configured) {
    const check = status.sync.peers[peer]
    if (check?.ok === true) continue
    items.push({
      id: `replica:${peer}`, state: 'pending', title: `Revisar la réplica de ${peer}`,
      summary: check?.ok === false ? 'La última comprobación falló' : 'Aún no se ha verificado',
      detail: 'Consulta el último resultado de este nodo en el estado de replicación.',
      time: check?.at, source: 'Replicación', to: cluster, action: 'Consultar réplica',
    })
  }
  if (status.git.enabled && !status.git.ready) items.push({
    id: 'git', state: 'pending', title: 'Revisar el historial Git',
    summary: 'El repositorio documental no está disponible',
    detail: 'Consulta el estado del repositorio Git del nodo y el último registro disponible.',
    source: status.node, to: cluster, action: 'Consultar estado de Git',
  })
  for (const entry of certificates) {
    const validity = expires(entry)
    if (!validity || validity.tone === 'current') continue
    items.push({
      id: `certificate:${entry.id}`, state: 'pending', title: entry.name, summary: validity.label,
      detail: `Consulta la vigencia de este certificado. Fecha de caducidad: ${formatDate(entry.certificate?.expires_at)}.`,
      source: 'Certificados', to: endpoint(entry), action: 'Ver certificado',
    })
  }
  for (const doc of manuals) {
    const progress = readManualProgress(userId, doc)
    if (!progress || progress.completed) continue
    items.push({
      id: `manual:${doc.id}`, state: 'started', title: doc.title,
      summary: `Página ${progress.page + 1} · ${progress.checked.length} pasos comprobados`,
      detail: doc.summary || 'Continúa el procedimiento desde la última página visitada en este navegador.',
      source: 'Manuales', to: manualUrl(doc.id), action: 'Continuar manual', documentUrl: `/documents/${doc.id}`,
    })
  }
  return items
}

function documentItems(documents: DocumentMeta[]): WorkItem[] {
  return documents.map(document => ({
    id: `document:${document.id}`, state: 'changed', title: document.title,
    summary: document.status === 'archived' ? 'Documento archivado' : 'Documento actualizado',
    detail: document.summary || 'Consulta la versión actual del documento.',
    time: document.updated_at, source: 'Bibliotecas', to: `/documents/${document.id}`, action: 'Leer documento',
  }))
}

function riverEvents(data: Dashboard) {
  const audited = new Set(data.recent_activity.map(event => event.entity_id).filter(Boolean))
  return [
    ...data.recent_activity.map(auditToEvent),
    ...data.recent_documents.filter(document => !audited.has(document.id)).map(documentToEvent),
  ]
}

function AttentionList({ items, checking }: { items: WorkItem[]; checking: boolean }) {
  if (!items.length) return <div className="pulse-calm"><CircleCheck size={20} aria-hidden="true" /><div>
    <strong>{checking ? 'Comprobando el resto de fuentes…' : 'Nada pendiente'}</strong>
    <span>{checking ? 'Certificados y manuales todavía se están consultando.' : 'Los avisos que necesiten una intervención aparecerán aquí.'}</span>
  </div></div>
  return <ul className="pulse-attention">{items.map(item => <li key={item.id} className="tone-warn">
    <span className="workbench-indicator pending" aria-hidden="true" />
    <div><strong>{item.title}</strong><span>{item.summary}{item.time ? ` · ${relativeDate(item.time)}` : ''}</span>
      <Link className="pulse-link" to={item.to}>{item.action}<ArrowRight size={15} aria-hidden="true" /></Link></div>
  </li>)}</ul>
}

export function DashboardPage({ activity = false }: { activity?: boolean }) {
  const { session } = useAuth()
  const canReadCertificates = hasFullControl(session?.role) && session?.identity_type === 'person'
  const [data, setData] = useState<Dashboard>()
  const [related, setRelated] = useState<{ certificates: Entry[]; manuals: DocumentMeta[] | null; notes: string[] }>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const refresh = () => setAttempt(value => value + 1)

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setError('')
    api<Dashboard>('/dashboard', { signal }).then(result => {
      if (!signal.aborted) setData(result)
    }).catch(caught => {
      if (!signal.aborted) setError(caught.message)
    })
    if (!activity) {
      const certificates = canReadCertificates
        ? api<{ items: Entry[] }>('/custody/entries?kind=certificate', { signal }).then(result => result.items)
        : Promise.resolve([])
      void Promise.allSettled([certificates, listManuals(signal)]).then(([certs, manuals]) => {
        if (signal.aborted) return
        setRelated({
          certificates: certs.status === 'fulfilled' ? certs.value : [],
          manuals: manuals.status === 'fulfilled' ? manuals.value : null,
          notes: [
            ...(certs.status === 'rejected' ? ['No se han podido comprobar los vencimientos de certificados.'] : []),
            ...(manuals.status === 'rejected' ? ['No se han podido consultar los manuales en curso.'] : []),
          ],
        })
      })
    }
    return () => controller.abort()
  }, [canReadCertificates, activity, attempt])

  useEffect(() => {
    if (activity) return
    const interval = window.setInterval(refresh, 30_000)
    return () => window.clearInterval(interval)
  }, [activity])

  if (!data) return error ? <ErrorState message={error} retry={refresh} /> : <LoadingState label="Tomando el pulso…" />
  const events = riverEvents(data)
  const empty = <><FileText size={20} aria-hidden="true" /><div><strong>Aún no hay actividad</strong><span>Los cambios en documentos{canReadCertificates ? ' y las operaciones' : ''} aparecerán aquí.</span></div></>
  if (activity) return <>
    <PageHeader eyebrow="Seguimiento" title="Actividad" description={canReadCertificates ? 'Cambios en documentos y últimas operaciones registradas.' : 'Cambios en los documentos a los que tienes acceso.'} actions={<>
      {canReadCertificates && <Link className="button secondary" to="/settings/logs">Abrir registros <ArrowUpRight size={16} /></Link>}
      <button className="button ghost" type="button" onClick={refresh}><RefreshCw size={17} /> Actualizar</button></>} />
    {error && <ErrorState message={error} retry={refresh} />}
    <ActivityRiver events={events} empty={empty} />
  </>

  const interventions = workItems(data.status, related?.certificates || [], related?.manuals || [], session?.user_id)
  const pending = interventions.filter(item => item.state === 'pending')
  const started = interventions.filter(item => item.state === 'started')
  const certificates = (related?.certificates || []).filter(entry => entry.certificate?.expires_at)

  return <div className="pulse-home">
    <NodeStrip status={data.status} actions={<button className="button secondary" type="button" onClick={refresh}><RefreshCw size={16} /> Actualizar</button>} />
    {error && <ErrorState message={error} retry={refresh} />}
    {related?.notes.map(note => <ErrorState key={note} message={note} retry={refresh} />)}
    <div className="pulse-grid">
      <ActivityRiver events={events} empty={empty} />
      <aside className="pulse-aside" aria-label="Pendiente">
        <section className="pulse-card">
          <header className="pulse-section-head"><h2>Necesita tu atención</h2><span className="pulse-count">{related ? pending.length : '…'}</span></header>
          <AttentionList items={pending} checking={!related} />
        </section>
        {started.length > 0 && <section className="pulse-card">
          <header className="pulse-section-head"><h2>{started.length === 1 ? 'Manual en curso' : 'Manuales en curso'}</h2><BookOpen size={17} aria-hidden="true" /></header>
          {started.map(item => <div className="pulse-manual" key={item.id}>
            <strong>{item.title}</strong><span>{item.summary}</span>
            <div className="page-actions"><Link className="button primary small" to={item.to}><Play size={15} /> Continuar</Link>
              {item.documentUrl && <Link className="button ghost small" to={item.documentUrl}><FileText size={15} /> Leer entero</Link>}</div>
          </div>)}
        </section>}
        {canReadCertificates && certificates.length > 0 && <section className="pulse-card">
          <header className="pulse-section-head"><h2>Caducidades</h2><Link className="pulse-link" to="/certificates">Ver todas<ArrowRight size={15} aria-hidden="true" /></Link></header>
          <ExpiryTimeline compact marks={certificates.map(entry => ({ id: entry.id, name: entry.name, expiresAt: entry.certificate!.expires_at, to: endpoint(entry) }))} />
        </section>}
      </aside>
      <section className="pulse-recent" aria-label="Documentos recientes">
        <header className="pulse-section-head"><h2>Cambiados hace poco</h2><Link className="pulse-link" to="/libraries">Biblioteca<ArrowRight size={15} aria-hidden="true" /></Link></header>
        {data.recent_documents.length ? data.recent_documents.slice(0, 6).map(document => <Link key={document.id} className="pulse-doc" to={`/documents/${document.id}`}>
          <FileText size={17} aria-hidden="true" /><span><strong>{document.title}</strong><small>{document.updated_by} · {relativeDate(document.updated_at)}</small></span>
        </Link>) : <p className="muted">Los documentos actualizados aparecerán aquí.</p>}
        <dl className="pulse-totals"><div><dt>Documentos</dt><dd>{data.counts.documents}</dd></div><div><dt>Bibliotecas</dt><dd>{data.counts.libraries}</dd></div><div><dt>Última réplica</dt><dd>{data.status.sync.last_sync_at ? relativeDate(data.status.sync.last_sync_at) : 'Sin datos'}</dd></div></dl>
      </section>
    </div>
  </div>
}
