const shellPrefix = 'mark-it-shell-'
const shellCache = shellPrefix + 'BUILD_REVISION'
const shellFiles = /* BUILD_SHELL */ []
const shellPaths = new Set(shellFiles)
const shellUrl = path => new URL(path, self.location.origin).href

self.addEventListener('install', event => event.waitUntil((async () => {
  if (!shellPaths.has('/index.html')) throw new Error('App shell is missing from the build')
  const cache = await caches.open(shellCache)
  await cache.addAll(shellFiles.map(path => new Request(shellUrl(path), { cache: 'reload' })))
})()))

self.addEventListener('activate', event => event.waitUntil((async () => {
  // The new worker waits for existing controlled tabs to finish with the old release.
  for (const key of await caches.keys()) if (key.startsWith(shellPrefix) && key !== shellCache) await caches.delete(key)
  await self.clients.claim()
})()))

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url)
  if (url.origin !== self.location.origin || url.pathname === '/api' || url.pathname.startsWith('/api/')
    || url.pathname === '/healthz' || event.request.method !== 'GET') return
  const path = shellPaths.has(url.pathname) ? url.pathname : event.request.mode === 'navigate' ? '/index.html' : null
  if (!path) return
  event.respondWith((async () => {
    const cached = await (await caches.open(shellCache)).match(shellUrl(path))
    return cached ?? fetch(event.request)
  })())
})

self.addEventListener('sync', event => {
  if (event.tag !== 'mark-it-outbox') return
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window' })
    if (!windows.length) throw new Error('No running Mark it client')
    for (const client of windows) client.postMessage({ type: 'mark-it-sync' })
  })())
})

self.addEventListener('push', event => event.waitUntil((async () => {
  const data = event.data?.json() ?? {}
  const task = data.task_id
  await self.registration.showNotification(data.title ?? 'Mark it', {
    body: data.body ?? '', icon: '/icon-192.png', badge: '/notification.png', tag: data.id,
    data, actions: task ? [
      { action: 'complete', title: 'Выполнено' },
      { action: 'snooze-15', title: 'Через 15 минут' },
      { action: 'snooze-60', title: 'Через час' },
      { action: 'snooze-1440', title: 'Завтра' },
      { action: 'open', title: 'Открыть' },
    ] : [],
  })
})()))

self.addEventListener('notificationclick', event => event.waitUntil((async () => {
  event.notification.close()
  const data = event.notification.data ?? {}
  const fallback = data.task_id ? '/?task=' + encodeURIComponent(data.task_id) : '/notifications'
  const target = new URL(data.url || fallback, self.location.origin)
  const safeTarget = target.origin === self.location.origin ? target.href : new URL(fallback, self.location.origin).href
  const action = event.action
  try {
    if (action === 'complete' && data.task_id) {
      const response = await fetch('/api/tasks/' + encodeURIComponent(data.task_id) + '/complete', { method: 'POST', credentials: 'same-origin' })
      if (response.ok) return
    } else if (action.startsWith('snooze-') && data.id) {
      const response = await fetch('/api/notifications/' + encodeURIComponent(data.id) + '/snooze', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ minutes: Number(action.slice(7)) }),
      })
      if (response.ok) return
    }
  } catch {
    // Open the task so the user can retry the action after reconnecting.
  }
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
  const current = windows.find(client => client.url === safeTarget)
  if (current) await current.focus()
  else await self.clients.openWindow(safeTarget)
})()))
