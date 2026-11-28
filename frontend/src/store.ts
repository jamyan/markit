import { defineStore } from 'pinia'
import { ref } from 'vue'
import { ApiError, request } from './api'
import { readSnapshot, writeSnapshot } from './offline'
import type { State } from './types'

export const useWorkspace = defineStore('workspace', () => {
  const state = ref<State>({ tasks: [], categories: [], lists: [], notifications: [], settings: {} })
  const status = ref<'loading' | 'locked' | 'ready' | 'error'>('loading')
  const offline = ref(false)
  const busy = ref(false)
  let generation = 0

  async function refresh() {
    const current = ++generation
    try {
      const incoming = await request<State>('/state')
      if (current !== generation) return
      if (!incoming.settings.timezone) {
        const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone
        const saved = await request<Record<string, unknown>>('/settings', 'PATCH', { timezone }).catch(() => undefined)
        if (current !== generation) return
        if (saved) incoming.settings = saved
      }
      state.value = incoming
      offline.value = false
      status.value = 'ready'
      await writeSnapshot(incoming).catch(() => undefined)
    } catch (error) {
      if (current !== generation) return
      if (error instanceof ApiError && [401, 403].includes(error.status)) {
        status.value = 'locked'
        await writeSnapshot().catch(() => undefined)
      } else if (error instanceof TypeError || !navigator.onLine) {
        const cached = await readSnapshot().catch(() => undefined)
        if (current !== generation) return
        offline.value = true
        if (cached) {
          state.value = cached
          status.value = 'ready'
        } else if (status.value !== 'ready') status.value = 'error'
      } else if (status.value !== 'ready') status.value = 'error'
    }
  }

  async function mutate(path: string, method: string, data?: unknown, headers?: HeadersInit) {
    if (offline.value || busy.value) throw new Error('Подождите завершения операции или восстановления сети')
    busy.value = true
    try {
      await request(path, method, data, headers)
      await refresh()
    } finally { busy.value = false }
  }

  return { state, status, offline, busy, refresh, mutate }
})
