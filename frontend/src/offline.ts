import type { State } from './types'

function open() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('mark-it', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('cache')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

export async function readSnapshot() {
  const db = await open()
  try {
    return await new Promise<State | undefined>((resolve, reject) => {
      const request = db.transaction('cache').objectStore('cache').get('state')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
  } finally { db.close() }
}

export async function writeSnapshot(state?: State) {
  const db = await open()
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('cache', 'readwrite')
      const store = tx.objectStore('cache')
      if (state) store.put(JSON.parse(JSON.stringify(state)), 'state')
      else store.delete('state')
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error)
    })
  } finally { db.close() }
}
