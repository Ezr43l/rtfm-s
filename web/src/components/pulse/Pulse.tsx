import { ChevronDown, CircleAlert, FileText, KeyRound, RadioTower, Server, ShieldCheck, type LucideIcon } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { formatDate, relativeDate } from '../../lib/api'
import type { AuditEvent, DocumentMeta, SystemStatus } from '../../types'

export type Tone = 'ok' | 'warn' | 'bad' | 'unknown' | 'info'

/* A heartbeat line drawn only for verified states: unknown or failed nodes stay flat. */
export function Heartbeat({ tone, seed = 1 }: { tone: Tone; seed?: number }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const element = canvas.current
    const context = element?.getContext('2d')
    if (!element || !context) return
    const color = getComputedStyle(element).color
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const beats = tone === 'ok' || tone === 'warn'
    const period = tone === 'warn' ? 150 : 110
    let frame = 0, raf = 0, last = 0
    const size = () => {
      const ratio = window.devicePixelRatio || 1
      element.width = Math.max(1, element.clientWidth * ratio)
      element.height = Math.max(1, element.clientHeight * ratio)
      context.setTransform(ratio, 0, 0, ratio, 0, 0)
    }
    const y = (x: number, height: number) => {
      const mid = height / 2
      if (!beats) return mid
      const phase = (x + seed * 37) % period
      if (phase > 40 && phase < 44) return mid - (phase - 40) * height * 0.09
      if (phase >= 44 && phase < 49) return mid - height * 0.36 + (phase - 44) * height * 0.13
      if (phase >= 49 && phase < 53) return mid + height * 0.29 - (phase - 49) * height * 0.07
      if (phase > 60 && phase < 72) return mid - Math.sin((phase - 60) / 12 * Math.PI) * height * 0.07
      return mid
    }
    const draw = (time: number) => {
      const width = element.clientWidth, height = element.clientHeight
      if (time - last > 33 || reduced) { frame += 1.6; last = time }
      context.clearRect(0, 0, width, height)
      context.lineWidth = 1.6
      context.lineJoin = 'round'
      context.setLineDash(tone === 'unknown' ? [4, 5] : [])
      const offset = reduced ? 0 : frame
      const gradient = context.createLinearGradient(0, 0, width, 0)
      gradient.addColorStop(0, 'transparent')
      gradient.addColorStop(1, color)
      context.strokeStyle = gradient
      context.beginPath()
      for (let x = 0; x <= width; x += 1) {
        const value = y(x + offset, height)
        if (x === 0) context.moveTo(x, value); else context.lineTo(x, value)
      }
      context.stroke()
      context.setLineDash([])
      context.fillStyle = color
      context.beginPath(); context.arc(width - 2, y(width + offset, height), 2.4, 0, Math.PI * 2); context.fill()
      if (!reduced && beats) raf = requestAnimationFrame(draw)
    }
    size()
    const observer = new ResizeObserver(() => { size(); if (reduced || !beats) draw(0) })
    observer.observe(element)
    raf = requestAnimationFrame(draw)
    return () => { cancelAnimationFrame(raf); observer.disconnect() }
  }, [tone, seed])
  return <canvas ref={canvas} className={`pulse-heartbeat tone-${tone}`} aria-hidden="true" />
}

type NodeView = { name: string; role: string; tone: Tone; facts: string[]; vip: boolean; detail: string }

export function clusterNodes(status: SystemStatus): NodeView[] {
  const connector = status.floating_ip_connector.state
  const local: NodeView = {
    name: status.node,
    role: status.role === 'active' ? 'Activo' : status.role === 'passive' ? 'Pasivo' : 'Sin verificar',
    tone: status.role === 'unknown' || connector === 'unknown' ? 'unknown' : connector === 'degraded' || (status.git.enabled && !status.git.ready) ? 'warn' : 'ok',
    vip: status.owns_floating_ip === true,
    facts: [`v${status.version}`, `reloj ${status.sync.clock}`, `${status.sync.active_documents} documentos`],
    detail: status.role_reason,
  }
  const peers = status.peers_configured.map((peer): NodeView => {
    const check = status.sync.peers[peer]
    return {
      name: peer, role: 'Réplica', vip: false,
      tone: check?.ok === true ? 'ok' : check?.ok === false ? 'bad' : 'unknown',
      facts: [check?.ok === true ? 'réplica correcta' : check?.ok === false ? 'última réplica fallida' : 'sin verificar', check?.at ? relativeDate(check.at) : 'sin datos'],
      detail: check?.error || (check?.at ? `Comprobado ${formatDate(check.at)}` : 'Todavía no hay una comprobación registrada.'),
    }
  })
  return [local, ...peers]
}

export function clusterHeadline(status: SystemStatus) {
  const nodes = clusterNodes(status)
  const problems = nodes.filter(node => node.tone === 'warn' || node.tone === 'bad').length
  const unknown = nodes.filter(node => node.tone === 'unknown').length
  if (problems) return problems === 1 ? 'Funciona, con un aviso' : `Funciona, con ${problems} avisos`
  if (unknown) return unknown === 1 ? 'Un nodo sin verificar' : `${unknown} nodos sin verificar`
  return 'Todo funciona'
}

export function NodeStrip({ status, actions, stacked = false, eyebrow = 'En directo' }: { status: SystemStatus; actions?: ReactNode; stacked?: boolean; eyebrow?: string }) {
  const nodes = clusterNodes(status)
  return <section className={`pulse-strip${stacked ? ' is-stacked' : ''}`} aria-label="Estado del clúster">
    <div className="pulse-strip-head">
      <div><span className="eyebrow">{eyebrow}</span><h1>{clusterHeadline(status)}</h1></div>
      <div className="pulse-strip-meta">
        {status.floating_ip && <span className="pulse-chip"><RadioTower size={15} aria-hidden="true" />IP flotante <strong>{status.floating_ip}</strong></span>}
        {actions}
      </div>
    </div>
    <div className="pulse-nodes">{nodes.map((node, index) => <article key={node.name} className={`pulse-node-card tone-${node.tone}${node.vip ? ' is-active' : ''}`} title={node.detail}>
      <header><span className="pulse-led" aria-hidden="true" /><strong>{node.name}</strong><span>{node.role}</span>
        {node.vip && <span className="pulse-token"><RadioTower size={13} aria-hidden="true" />IP flotante</span>}</header>
      <Heartbeat tone={node.tone} seed={index + 1} />
      <footer>{node.facts.map(fact => <span key={fact}>{fact}</span>)}</footer>
    </article>)}</div>
  </section>
}

/* Activity as a timeline. */
export type RiverEvent = {
  id: string
  at: string
  kind: 'document' | 'operation' | 'access' | 'alert'
  tone: Tone
  title: string
  summary: string
  facts: [string, string][]
  to?: string
  action?: string
}

const kindMeta: Record<RiverEvent['kind'], { label: string; icon: LucideIcon }> = {
  document: { label: 'Documentos', icon: FileText },
  operation: { label: 'Operaciones', icon: Server },
  access: { label: 'Accesos', icon: KeyRound },
  alert: { label: 'Alertas', icon: CircleAlert },
}

const actionNames: Record<string, string> = {
  create: 'Documento creado', update: 'Documento actualizado', archive: 'Documento archivado', unarchive: 'Documento recuperado del archivo',
  delete: 'Documento enviado a la papelera', restore: 'Documento restaurado', purge: 'Documento eliminado definitivamente', 'document.move': 'Documento movido',
  'document.image.upload': 'Imagen añadida a un documento', 'library.create': 'Biblioteca creada', 'library.update': 'Biblioteca actualizada', 'library.delete': 'Biblioteca eliminada',
  'category.create': 'Carpeta creada', 'category.update': 'Carpeta actualizada', 'category.delete': 'Carpeta eliminada',
  'auth.login': 'Inicio de sesión', 'auth.login_rejected': 'Inicio de sesión rechazado', 'auth.logout': 'Cierre de sesión',
  'custody.access': 'Permisos de uso cambiados', 'custody.use': 'Credencial entregada a un cliente', 'custody.use_denied': 'Uso de credencial denegado',
  'custody.create': 'Credencial guardada', 'custody.delete': 'Credencial eliminada', 'custody.rotate': 'Credencial sustituida', 'custody.details': 'Ficha de credencial actualizada',
  'custody.grant': 'Permiso de uso concedido', 'custody.grant_removed': 'Permiso de uso retirado',
  'user.created': 'Cuenta creada', 'api_client.created': 'Cliente API creado', 'api_client.updated': 'Cliente API actualizado',
  'api_client.token_rotated': 'Token API rotado', 'api_client.revoked': 'Token API revocado', 'api_client.deleted': 'Cliente API eliminado',
}

export function auditToEvent(event: AuditEvent): RiverEvent {
  const failed = event.level === 'error' || /denied|rejected|fail/.test(event.action) || (event.result && !/^(ok|success|allowed)$/i.test(event.result))
  const warning = event.level === 'warning'
  const kind: RiverEvent['kind'] = failed ? 'alert' : /^(custody|auth|api_client)/.test(event.action) ? 'access' : /^(create|update|archive|unarchive|delete|restore|purge|document)/.test(event.action) ? 'document' : 'operation'
  return {
    id: `audit:${event.event_id}`, at: event.timestamp, kind,
    tone: failed ? 'bad' : warning ? 'warn' : kind === 'document' ? 'info' : 'ok',
    title: actionNames[event.action] || event.action,
    summary: `${event.actor} · ${event.node}`,
    facts: [['Resultado', event.result || '—'], ['Origen', event.source], ['Operación', event.operation_id.slice(0, 12)], ...(event.entity_type ? [['Entidad', event.entity_type] as [string, string]] : [])],
    to: event.entity_type === 'document' && event.entity_id && event.action !== 'purge' ? `/documents/${event.entity_id}` : undefined,
    action: 'Abrir documento',
  }
}

export function documentToEvent(document: DocumentMeta): RiverEvent {
  return {
    id: `document:${document.id}`, at: document.updated_at, kind: 'document', tone: 'info',
    title: document.title,
    summary: document.status === 'archived' ? 'Documento archivado' : `Actualizado por ${document.updated_by || 'RTFM'}`,
    facts: [['Estado', document.status === 'archived' ? 'Archivado' : 'Activo'], ['Versión', String(document.version.clock)], ['Nodo', document.version.node]],
    to: `/documents/${document.id}`, action: 'Leer documento',
  }
}

function dayLabel(value: string) {
  const date = new Date(value), today = new Date()
  const days = Math.round((new Date(today.toDateString()).getTime() - new Date(date.toDateString()).getTime()) / 86_400_000)
  if (days === 0) return 'Hoy'
  if (days === 1) return 'Ayer'
  return new Intl.DateTimeFormat('es-ES', { weekday: 'long', day: 'numeric', month: 'long' }).format(date)
}

const timeOf = (value: string) => new Intl.DateTimeFormat('es-ES', { hour: '2-digit', minute: '2-digit' }).format(new Date(value))

export function ActivityRiver({ events, empty }: { events: RiverEvent[]; empty: ReactNode }) {
  const kinds = (['document', 'operation', 'access', 'alert'] as const).filter(kind => events.some(event => event.kind === kind))
  const [filter, setFilter] = useState<'all' | RiverEvent['kind']>('all')
  const [open, setOpen] = useState('')
  const visible = events.filter(event => filter === 'all' || event.kind === filter).sort((a, b) => b.at.localeCompare(a.at))
  const days = [...new Set(visible.map(event => dayLabel(event.at)))]
  return <section className="pulse-river" aria-label="Actividad">
    <header className="pulse-section-head"><h2>Actividad</h2>
      {kinds.length > 1 && <div className="pulse-seg" role="group" aria-label="Filtrar actividad">
        <button type="button" aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>Todo</button>
        {kinds.map(kind => <button key={kind} type="button" aria-pressed={filter === kind} onClick={() => setFilter(kind)}>{kindMeta[kind].label}</button>)}
      </div>}
    </header>
    {visible.length ? days.map(day => <div key={day} className="pulse-day-group">
      <div className="pulse-day"><span>{day}</span></div>
      <ol className="pulse-events">{visible.filter(event => dayLabel(event.at) === day).map(event => {
        const Icon = kindMeta[event.kind].icon, expanded = open === event.id
        return <li key={event.id} className={`pulse-event tone-${event.tone}${expanded ? ' is-open' : ''}`}>
          <time dateTime={event.at} title={formatDate(event.at)}>{timeOf(event.at)}</time>
          <span className="pulse-event-dot" aria-hidden="true" />
          <div className="pulse-event-card">
            <button type="button" className="pulse-event-head" aria-expanded={expanded} onClick={() => setOpen(expanded ? '' : event.id)}>
              <span className="pulse-event-icon"><Icon size={17} aria-hidden="true" /></span>
              <span className="pulse-event-text"><strong>{event.title}</strong><span>{event.summary}</span></span>
              <span className="pulse-event-kind">{kindMeta[event.kind].label}</span>
              <ChevronDown className="pulse-chevron" size={17} aria-hidden="true" />
            </button>
            {expanded && <div className="pulse-event-body">
              <dl>{event.facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}<div><dt>Fecha</dt><dd>{formatDate(event.at)}</dd></div></dl>
              {event.to && <Link className="button primary small" to={event.to}>{event.action}</Link>}
            </div>}
          </div>
        </li>
      })}</ol>
    </div>) : <div className="pulse-empty">{empty}</div>}
  </section>
}

/* Certificates on an expiry axis. */
export type ExpiryMark = { id: string; name: string; expiresAt: string; to: string }

export function ExpiryTimeline({ marks, compact = false, horizon = 240 }: { marks: ExpiryMark[]; compact?: boolean; horizon?: number }) {
  const now = Date.now()
  const placed = marks.map(mark => ({ ...mark, days: Math.ceil((Date.parse(mark.expiresAt) - now) / 86_400_000) }))
    .filter(mark => Number.isFinite(mark.days)).sort((a, b) => a.days - b.days)
  const later = placed.filter(mark => mark.days > horizon).length
  const inRange = placed.filter(mark => mark.days <= horizon)
  const ticks = [0, 30, 90, 180, horizon]
  return <div className={`pulse-expiry${compact ? ' is-compact' : ''}`}>
    <div className="pulse-expiry-axis" aria-hidden="true">{ticks.map(tick => <span key={tick} style={{ left: `${tick / horizon * 100}%` }}>{tick ? `${tick} d` : 'Hoy'}</span>)}</div>
    <div className="pulse-expiry-track">
      <i className="pulse-expiry-zone" style={{ width: `${30 / horizon * 100}%` }} />
      {inRange.map((mark, index) => <Link key={mark.id} to={mark.to} className={`pulse-expiry-mark${mark.days <= 30 ? ' is-warn' : ''}${mark.days <= 0 ? ' is-bad' : ''}`}
        style={{ left: `${Math.max(0, mark.days) / horizon * 100}%`, ['--i' as string]: index }} aria-label={`${mark.name}: ${mark.days <= 0 ? 'caducado' : `caduca en ${mark.days} días`}`}>
        <span>{mark.name}<i>{mark.days <= 0 ? 'caducado' : `${mark.days} d`}</i></span>
      </Link>)}
    </div>
    {later > 0 && <p className="pulse-expiry-note"><ShieldCheck size={14} aria-hidden="true" />{later === 1 ? 'Otro certificado caduca' : `Otros ${later} certificados caducan`} después de {horizon} días.</p>}
  </div>
}


