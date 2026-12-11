import type { DocumentMeta } from '../types'
import { api } from './api'

export const manualTag = 'manual'

export function isManual(tags: readonly string[]) {
  return tags.some(tag => tag.trim().toLocaleLowerCase('es') === manualTag)
}

export function manualUrl(id: string) {
  return `/documents/${id}?view=manual`
}

export interface ManualProgress {
  page: number
  checked: number[]
  completed: boolean
}

export const initialProgress: ManualProgress = { page: 0, checked: [], completed: false }

function storageKey(userId: string, document: DocumentMeta) {
  const { clock, timestamp, node } = document.version
  return `rtfm:manual:${userId}:${document.id}:${clock}:${timestamp}:${node}`
}

export function readManualProgress(userId: string | null | undefined, document: DocumentMeta): ManualProgress | null {
  if (!userId) return null
  try {
    const raw = localStorage.getItem(storageKey(userId, document))
    if (raw === null) return null
    const saved: ManualProgress = JSON.parse(raw)
    if (!saved || !Number.isInteger(saved.page) || saved.page < 0 || !Array.isArray(saved.checked) ||
      !saved.checked.every(step => Number.isInteger(step) && step >= 0)) return null
    return { page: saved.page, checked: [...new Set(saved.checked)], completed: saved.completed === true }
  } catch {
    return null
  }
}

export function writeManualProgress(userId: string | null | undefined, document: DocumentMeta, progress: ManualProgress) {
  if (!userId) return false
  try {
    localStorage.setItem(storageKey(userId, document), JSON.stringify(progress))
    return true
  } catch {
    return false
  }
}

export async function listManuals(signal: AbortSignal) {
  const { items } = await api<{ items: DocumentMeta[] }>('/documents?status=active&query=manual', { signal })
  return items.filter(document => isManual(document.tags))
}
