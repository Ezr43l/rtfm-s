import {
  Activity, Archive, BookOpen, Brain, ChevronDown, Files, KeyRound, LogOut, Moon, Network, RadioTower,
  ScrollText, Search, Settings, Star, Sun, Tags, Trash2, UserRound, UsersRound,
} from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { useTheme } from '../context/ThemeContext'
import { hasFullControl } from '../lib/permissions'
import type { PublicSystemStatus } from '../types'

type Icon = typeof Activity
type PrimaryItem = { to: string; label: string; icon: Icon; match: string[]; administrator?: boolean }
type MenuItem = { to: string; label: string; icon: Icon; administrator?: boolean }

const primary: PrimaryItem[] = [
  { to: '/dashboard', label: 'Pulso', icon: Activity, match: ['/dashboard', '/activity'] },
  { to: '/libraries', label: 'Documentos', icon: Files, match: ['/libraries', '/documents', '/search'] },
  { to: '/manuals', label: 'Manuales', icon: BookOpen, match: ['/manuals'] },
  { to: '/credentials', label: 'Material', icon: KeyRound, match: ['/credentials', '/certificates', '/custody'], administrator: true },
  { to: '/cerebro', label: 'Cerebro', icon: Brain, match: ['/cerebro'] },
  { to: '/administration/cluster', label: 'Clúster', icon: Network, match: ['/administration/cluster'] },
]

const more: { label: string; items: MenuItem[] }[] = [
  { label: 'Documentación', items: [
    { to: '/activity', label: 'Actividad', icon: Activity },
    { to: '/favorites', label: 'Favoritos', icon: Star },
    { to: '/tags', label: 'Etiquetas', icon: Tags },
    { to: '/archive', label: 'Archivados', icon: Archive },
    { to: '/trash', label: 'Papelera', icon: Trash2 },
  ] },
  { label: 'Administración', items: [
    { to: '/settings/users', label: 'Usuarios', icon: UsersRound, administrator: true },
    { to: '/settings/logs', label: 'Registros', icon: ScrollText, administrator: true },
    { to: '/settings/system', label: 'Configuración', icon: Settings, administrator: true },
  ] },
]

const isActive = (pathname: string, match: string[]) => match.some(prefix => pathname === prefix || pathname.startsWith(prefix + '/'))

export function BrandMark() {
  return <svg className="pulse-mark" viewBox="0 0 64 64" width="30" height="30" aria-hidden="true">
    <rect className="mark-tile" x="1" y="1" width="62" height="62" rx="15" />
    <rect className="mark-page" x="16" y="13" width="32" height="39" rx="4" />
    <path className="mark-lines" d="M22.5 27h10M22.5 34h14M22.5 41h8" />
    <path className="mark-ribbon" d="M37 8h9v24l-4.5-4.2L37 32Z" />
  </svg>
}

function ThemeButton({ className = '' }: { className?: string }) {
  const { theme, toggle } = useTheme()
  const label = theme === 'dark' ? 'Usar tema claro' : 'Usar tema oscuro'
  return <button type="button" className={`icon-button ${className}`} onClick={toggle} aria-label={label} title={label}>
    {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
  </button>
}

function connectorLabel(state: PublicSystemStatus['floating_ip_connector']['state']) {
  if (state === 'degraded') return { text: 'Revisar conector', tone: 'warn' }
  if (state === 'unknown') return { text: 'Conector sin verificar', tone: 'warn' }
  if (state === 'manual') return { text: 'Activo (manual)', tone: 'ok' }
  return { text: 'Activo', tone: 'ok' }
}

export function AppShell({ status }: { status: PublicSystemStatus }) {
  const { session, logout } = useAuth()
  const { theme, toggle } = useTheme()
  const [query, setQuery] = useState('')
  const [menuOpen, setMenuOpen] = useState(false)
  const [logoutError, setLogoutError] = useState('')
  const menuButton = useRef<HTMLButtonElement>(null)
  const menuPanel = useRef<HTMLDivElement>(null)
  const nav = useRef<HTMLElement>(null)
  const ink = useRef<HTMLSpanElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const main = useRef<HTMLElement>(null)
  const navigate = useNavigate()
  const location = useLocation()
  const previousPath = useRef(location.pathname)
  const administrator = hasFullControl(session?.role) && session?.identity_type === 'person'
  const connector = connectorLabel(status.floating_ip_connector.state)
  const items = primary.filter(item => !item.administrator || administrator)

  useEffect(() => {
    if (previousPath.current === location.pathname) return
    previousPath.current = location.pathname
    setMenuOpen(false)
    if (!location.hash) window.scrollTo(0, 0)
    main.current?.focus({ preventScroll: true })
  }, [location.pathname, location.hash])

  useEffect(() => {
    if (location.pathname === '/search') setQuery(new URLSearchParams(location.search).get('q') || '')
  }, [location.pathname, location.search])

  const placeInk = useCallback(() => {
    const bar = ink.current, current = nav.current?.querySelector<HTMLElement>('[aria-current="page"]')
    if (!bar) return
    if (!current) { bar.style.opacity = '0'; return }
    bar.style.opacity = '1'
    bar.style.width = `${Math.max(0, current.offsetWidth - 20)}px`
    bar.style.transform = `translateX(${current.offsetLeft + 10}px)`
  }, [])
  useLayoutEffect(placeInk, [placeInk, location.pathname, items.length])
  useEffect(() => {
    window.addEventListener('resize', placeInk)
    void document.fonts?.ready.then(placeInk)
    return () => window.removeEventListener('resize', placeInk)
  }, [placeInk])

  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        search.current?.focus()
        search.current?.select()
      }
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [])

  useEffect(() => {
    if (!menuOpen) return
    const outside = (event: PointerEvent) => {
      const target = event.target as Node
      if (!menuPanel.current?.contains(target) && !menuButton.current?.contains(target)) setMenuOpen(false)
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [menuOpen])

  const submitSearch = (event: React.FormEvent) => {
    event.preventDefault()
    const value = query.trim()
    navigate(value ? `/search?q=${encodeURIComponent(value)}` : '/search')
    search.current?.blur()
  }

  return <div className="pulse-shell" onKeyDown={event => {
    if (event.key === 'Escape' && menuOpen) {
      setMenuOpen(false)
      menuButton.current?.focus()
    }
  }}>
    <a className="skip-link" href="#main-content">Saltar al contenido</a>
    <header className="pulse-top">
      <Link className="pulse-brand" to="/dashboard" aria-label="RTFM, inicio">
        <BrandMark /><strong>RTFM</strong>
      </Link>
      <nav className="pulse-nav" ref={nav} aria-label="Navegación principal">
        {items.map(({ to, label, icon: ItemIcon, match }) => {
          const active = isActive(location.pathname, match)
          return <Link key={to} to={to} aria-current={active ? 'page' : undefined} title={label}>
            <ItemIcon size={17} aria-hidden="true" /><span>{label}</span>
          </Link>
        })}
        <span className="pulse-ink" ref={ink} aria-hidden="true" />
      </nav>
      <form className="pulse-search" onSubmit={submitSearch} role="search">
        <Search size={16} aria-hidden="true" />
        <input ref={search} type="search" value={query} onChange={event => setQuery(event.target.value)}
          placeholder="Buscar documentación" aria-label="Buscar documentación" />
        <kbd aria-hidden="true">Ctrl K</kbd>
      </form>
      <Link className={`pulse-node is-${connector.tone}`} to="/administration/cluster" title={status.floating_ip_connector.error || connector.text}>
        <RadioTower size={16} aria-hidden="true" /><span><strong>{status.node}</strong> {connector.text}</span>
      </Link>
      <div className="pulse-more">
        <button type="button" ref={menuButton} className="pulse-more-button" aria-label="Más" aria-haspopup="true" aria-expanded={menuOpen}
          aria-controls="pulse-more-panel" onClick={() => setMenuOpen(open => !open)}>
          <span className="pulse-avatar" aria-hidden="true">{(session?.display_name || session?.actor || '?').slice(0, 1).toUpperCase()}</span>
          <span className="pulse-more-label">Más</span><ChevronDown size={15} aria-hidden="true" />
        </button>
        {menuOpen && <div className="pulse-more-panel" id="pulse-more-panel" ref={menuPanel}>
          <div className="pulse-account"><strong>{session?.display_name || session?.actor}</strong><span>RTFM {status.version} · {status.node}</span></div>
          {more.map(group => {
            const visible = group.items.filter(item => !item.administrator || administrator)
            return visible.length > 0 && <div className="pulse-more-group" key={group.label}>
              <span>{group.label}</span>
              {visible.map(({ to, label, icon: ItemIcon }) => <Link key={to} to={to} aria-current={location.pathname === to ? 'page' : undefined} onClick={() => setMenuOpen(false)}>
                <ItemIcon size={16} aria-hidden="true" />{label}
              </Link>)}
            </div>
          })}
          <div className="pulse-more-group">
            <span>Cuenta</span>
            <Link to="/profile" onClick={() => setMenuOpen(false)}><UserRound size={16} aria-hidden="true" />Mi perfil</Link>
            <button type="button" onClick={toggle}>{theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}{theme === 'dark' ? 'Tema claro' : 'Tema oscuro'}</button>
            <button type="button" onClick={() => {
              setLogoutError('')
              void logout().catch(() => setLogoutError('No se pudo cerrar la sesión.'))
            }}><LogOut size={16} />Cerrar sesión</button>
            {logoutError && <p role="alert">{logoutError}</p>}
          </div>
        </div>}
      </div>
    </header>
    <main className="page pulse-page" id="main-content" ref={main} tabIndex={-1}>
      <Outlet key={location.pathname} />
    </main>
    <footer className="pulse-footer"><span>RTFM {status.version}</span><a href="https://discord.gg/8MAT6ZGJTW" target="_blank" rel="noreferrer">Soporte en Discord</a></footer>
  </div>
}

export function PassiveNode({ status }: { status: PublicSystemStatus }) {
  const unknown = status.role === 'unknown'
  return <main className="passive-page">
    <ThemeButton className="passive-theme" />
    <section className="passive-card">
      <span className="passive-brand"><BrandMark /></span>
      <h1>{unknown ? 'No se puede determinar el nodo activo' : 'Este nodo está en espera'}</h1>
      <p>{unknown
        ? <><strong>{status.node}</strong> mantiene las escrituras bloqueadas mientras se verifica la IP flotante.</>
        : <><strong>{status.node}</strong> está en modo pasivo. Abre el nodo activo para trabajar con tus documentos.</>}</p>
      <div className="passive-status"><span className={`workbench-indicator ${unknown ? 'attention' : ''}`} /><div>
        <strong>{unknown ? 'Estado sin verificar' : 'Nodo en espera'}</strong>
        <span>{status.floating_ip_connector.error || status.role_reason}</span>
      </div></div>
      {status.active_url && <a className="button primary wide" href={status.active_url}>Abrir el nodo activo</a>}
      <div className="passive-meta"><span>Versión {status.version}</span><span>Intervalo de réplica {Math.round(status.sync_interval_seconds / 60)} min</span></div>
      <a className="passive-support" href="https://discord.gg/8MAT6ZGJTW" target="_blank" rel="noreferrer">Soporte en Discord</a>
    </section>
  </main>
}

export function ContentCard({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <section className={`content-card ${className}`}>{children}</section>
}
