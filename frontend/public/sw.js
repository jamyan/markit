const shellCache = 'mark-it-shell-v2'

async function rememberShell(response) {
  if (!response.ok || !response.headers.get('Content-Type')?.includes('text/html')) return
  const cache = await caches.open(shellCache)
  const html = await response.clone().text()
  const assets = [...html.matchAll(/(?:href|src)="(\/assets\/[^"]+)"/g)].map(match => match[1])
  if (!assets.length) return
  const missing = (await Promise.all(assets.map(async path => [path, await cache.match(path)]))).filter(([, cached]) => !cached).map(([path]) => path)
  if (missing.length) await cache.addAll(missing)
  await cache.put('/', response)
  for (const request of await cache.keys()) {
    const path = new URL(request.url).pathname
    if (path.startsWith('/assets/') && !assets.includes(path)) await cache.delete(request)
  }
}

self.addEventListener('install', event => event.waitUntil((async () => {
  const cache = await caches.open(shellCache)
  const shell = await fetch('/', { cache: 'reload' })
  if (!shell.ok) throw new Error('Cannot install app shell')
  await cache.addAll(['/mark.svg', '/icon-192.png', '/notification.png'])
  await rememberShell(shell)
})()))

self.addEventListener('activate', event => event.waitUntil((async () => {
  for (const key of await caches.keys()) if (key.startsWith('mark-it-shell-') && key !== shellCache) await caches.delete(key)
  await self.clients.claim()
})()))

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url)
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/') || event.request.method !== 'GET') return
  if (event.request.mode === 'navigate') {
    const navigation = fetch(event.request)
    event.waitUntil(navigation.then(response => rememberShell(response.clone())).catch(() => undefined))
    event.respondWith(navigation.catch(async () => await caches.match('/') ?? Response.error()))
  } else if (url.pathname.startsWith('/assets/') || ['/mark.svg', '/icon-192.png', '/notification.png'].includes(url.pathname)) {
    event.respondWith(caches.match(event.request).then(async cached => cached ?? fetch(event.request)))
  }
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
