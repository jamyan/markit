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
