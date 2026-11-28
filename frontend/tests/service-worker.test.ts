import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

function worker(clientOpen = true) {
  const handlers = new Map<string, (event: any) => void>()
  const stored = new Map<string, Response>()
  const received: unknown[] = []
  const cache = {
    async addAll(requests: Request[]) {
      for (const request of requests) stored.set(request.url, new Response(request.url))
    },
    async match(input: string | Request) {
      return stored.get(typeof input === 'string' ? input : input.url)
    },
  }
  const origin = 'https://markit.example'
  const source = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8')
    .replace('/* BUILD_SHELL */ []', '["/index.html", "/assets/app.js", "/manifest.webmanifest"]')
  runInNewContext(source, {
    self: {
      location: { origin },
      clients: {
        async matchAll() {
          return clientOpen ? [{ postMessage: (message: unknown) => received.push(message) }] : []
        },
      },
      addEventListener(name: string, handler: (event: any) => void) { handlers.set(name, handler) },
    },
    caches: { async open() { return cache } },
    URL,
    Request,
    Response,
    async fetch() { throw new TypeError('Network unavailable') },
  })
  function dispatch(name: string, event: object = {}) {
    let work: Promise<unknown> | undefined
    handlers.get(name)?.({
      ...event,
      waitUntil(promise: Promise<unknown>) { work = promise },
      respondWith(promise: Promise<unknown>) { work = promise },
    })
    return work
  }
  return { origin, stored, received, dispatch }
}

test('installation precaches the release and serves nested offline navigations', async () => {
  const { origin, stored, dispatch } = worker()
  await dispatch('install')
  assert.deepEqual([...stored.keys()], [
    origin + '/index.html', origin + '/assets/app.js', origin + '/manifest.webmanifest',
  ])
  const offlinePage = await dispatch('fetch', {
    request: { url: origin + '/planning?task=42', method: 'GET', mode: 'navigate' },
  }) as Response
  assert.equal(await offlinePage.text(), origin + '/index.html')
  assert.equal(dispatch('fetch', { request: { url: origin + '/healthz', method: 'GET' } }), undefined)
  assert.equal(dispatch('fetch', { request: { url: origin + '/api', method: 'GET', mode: 'navigate' } }), undefined)
  assert.equal(dispatch('fetch', { request: { url: origin + '/api/state', method: 'GET' } }), undefined)
})

test('Background Sync wakes an open client for the outbox tag only', async () => {
  const { dispatch, received } = worker()
  assert.equal(dispatch('sync', { tag: 'other' }), undefined)
  await dispatch('sync', { tag: 'mark-it-outbox' })
  assert.equal(JSON.stringify(received), '[{"type":"mark-it-sync"}]')
})

test('Background Sync without an open client leaves the event eligible for retry', async () => {
  const { dispatch } = worker(false)
  await assert.rejects(dispatch('sync', { tag: 'mark-it-outbox' })!, /No running Mark it client/)
})
