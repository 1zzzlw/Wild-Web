import type { SceneDocument } from '../types/scene'

export type LocalSceneDraft = Pick<SceneDocument, 'blueprint' | 'name' | 'revision' | 'savedRevision' | 'savedAt'>
  & { importCategoryId?: number }

const drafts = new Map<string, LocalSceneDraft | null>()
let database: Promise<IDBDatabase> | undefined

function accessDraft<T>(mode: IDBTransactionMode, action: (table: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('wild-editor-drafts', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('scenes')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error('本地草稿库无法打开'))
  })
  return database.then(connection => new Promise((resolve, reject) => {
    const transaction = connection.transaction('scenes', mode)
    const request = action(transaction.objectStore('scenes'))
    transaction.oncomplete = () => resolve(request.result)
    transaction.onabort = () => reject(transaction.error)
  }))
}

export async function readLocalSceneDraft(key: string): Promise<LocalSceneDraft | undefined> {
  if (drafts.has(key)) return drafts.get(key) ?? undefined
  try {
    const stored = await accessDraft('readonly', table => table.get(key)) as LocalSceneDraft | undefined
    if (!drafts.has(key) && stored) drafts.set(key, stored)
    return drafts.get(key) ?? undefined
  } catch {
    return undefined
  }
}

export async function writeLocalSceneDraft(key: string, draft: LocalSceneDraft): Promise<boolean> {
  const previous = drafts.get(key)
  if (previous?.blueprint === draft.blueprint && previous.revision === draft.revision
    && previous.savedRevision === draft.savedRevision && previous.importCategoryId === draft.importCategoryId) return true
  drafts.set(key, draft)
  try {
    await accessDraft('readwrite', table => table.put(draft, key))
    return true
  } catch {
    return false
  }
}

export async function removeLocalSceneDraft(key: string): Promise<void> {
  drafts.set(key, null)
  try {
    await accessDraft('readwrite', table => table.delete(key))
  } catch { /* 内存中仍按已保存处理。 */ }
}
