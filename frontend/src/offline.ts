import type { State, Task } from './types'
import type { TaskOperation } from './taskProjection'

export interface ServerState extends State {
  owner: string
  revision: string
}

export interface PendingOperation extends TaskOperation {
  attempts: number
  status: 'pending' | 'conflict' | 'error'
  error?: string
  local: Task | null
  projected?: Record<string, Task>
  dependsOn: string[]
  affectedIds?: string[]
  wire?: TaskOperation
}

export interface LocalWorkspace {
  server: ServerState
  view: State
  queue: PendingOperation[]
  lastSync?: string
}

interface Lease { holder: string; until: number }
interface Control { owner?: string; signedOut?: boolean; legacyRetired?: boolean; lease?: Lease }

function open() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('mark-it', 2)
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains('cache')) request.result.createObjectStore('cache')
      request.result.createObjectStore('workspaces')
    }
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close()
      resolve(request.result)
    }
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error('Закройте старые вкладки Mark it для обновления хранилища'))
  })
}

export async function updateLocal<T>(action: (workspace: LocalWorkspace | undefined, control: Control,
  save: (value: LocalWorkspace) => void) => T): Promise<T> {
  const db = await open()
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction('workspaces', 'readwrite', { durability: 'strict' })
      const store = tx.objectStore('workspaces')
      const controlRequest = store.get('control')
      let result: T
      let failure: unknown
      controlRequest.onsuccess = () => {
        const control: Control = controlRequest.result ?? {}
        const before = JSON.stringify(control)
        const run = (workspace?: LocalWorkspace) => {
          try {
            result = action(workspace, control, value => store.put(value, 'owner:' + value.server.owner))
            if (JSON.stringify(control) !== before) store.put(control, 'control')
          } catch (error) {
            failure = error
            tx.abort()
          }
        }
        if (!control.owner) run()
        else {
          const read = store.get('owner:' + control.owner)
          read.onsuccess = () => run(read.result)
        }
      }
      tx.oncomplete = () => resolve(result)
      tx.onabort = () => reject(failure ?? tx.error ?? new Error('Не удалось сохранить изменения на устройстве'))
    })
  } finally { db.close() }
}

export async function readOwner(owner: string) {
  const db = await open()
  try {
    return await new Promise<LocalWorkspace | undefined>((resolve, reject) => {
      const req = db.transaction('workspaces').objectStore('workspaces').get('owner:' + owner)
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
  } finally { db.close() }
}

export async function readLegacySnapshot() {
  const db = await open()
  try {
    return await new Promise<State | undefined>((resolve, reject) => {
      const req = db.transaction('cache').objectStore('cache').get('state')
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
  } finally { db.close() }
}
