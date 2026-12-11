import { File, KeyRound, LockKeyhole, ShieldCheck, Terminal } from 'lucide-react'

export const credentialTypes = {
  password: { label: 'Contraseñas', singular: 'Contraseña', icon: LockKeyhole },
  token: { label: 'Tokens / API', singular: 'Token / API', icon: KeyRound },
  ssh: { label: 'Claves SSH', singular: 'Clave SSH', icon: Terminal },
  file: { label: 'Archivos', singular: 'Archivo', icon: File },
  certificate: { label: 'Certificados', singular: 'Certificado', icon: ShieldCheck },
}

export type Kind = keyof typeof credentialTypes
export type Client = { id: string; name: string }
export type Entry = {
  id: string
  scope_id: string
  name: string
  kind: Kind
  services: string[]
  filename: string | null
  username?: string | null
  url?: string | null
  notes?: string | null
  has_private_key: boolean
  text_preview: boolean
  catalog_status: 'active' | 'review' | 'archived'
  review_note?: string | null
  certificate?: { not_before: string; expires_at: string } | null
  api_clients: string[]
  api_private_key_clients: string[]
}

export function endpoint(entry: Entry): string {
  return `/custody/${entry.scope_id}/${entry.id}`
}

export function credentialFilename(entry: Entry): string {
  return entry.filename || (entry.kind === 'certificate' ? 'certificado.pem' : entry.kind === 'ssh' ? 'clave-ssh.key' : entry.text_preview ? 'credencial.txt' : 'archivo')
}

export const normalizeCredentialSearch = (text: string) => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('es')

export function valueFormat(entry: Entry): string {
  if (!entry.text_preview) return 'Archivo binario'
  if (entry.kind === 'certificate') return 'PEM'
  return 'Texto'
}

export function expires(entry: Entry): { label: string; tone: string } | undefined {
  if (!entry.certificate) return
  const days = Math.ceil((Date.parse(entry.certificate.expires_at) - Date.now()) / 86_400_000)
  if (days <= 0) return { label: 'Caducado', tone: 'expired' }
  if (Date.parse(entry.certificate.not_before) > Date.now()) return { label: 'Aún no válido', tone: 'expiring' }
  return days <= 30
    ? { label: days === 1 ? 'Caduca en 1 día' : `Caduca en ${days} días`, tone: 'expiring' }
    : { label: 'Vigente', tone: 'current' }
}
