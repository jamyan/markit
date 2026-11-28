import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { ApiError, request } from './api'
import { readLegacySnapshot, readOwner, updateLocal } from './offline'
import type { LocalWorkspace, PendingOperation, ServerState } from './offline'
import { applyTaskOperation, createDuplicateIds, newTaskId } from './taskProjection'
import type { TaskAction, TaskOperation } from './taskProjection'
import type { State, Task, TaskPatch } from './types'

const emptyState = (): State => ({ tasks: [], categories: [], lists: [], notifications: [], settings: {} })
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const errorMessage = (error: unknown) => error instanceof Error ? error.message : 'Не удалось синхронизировать изменения'
const findTask = (state: State, id: string) => state.tasks.find(task => task.id === id) ?? null
const taskPath = /^\/tasks(?:\/([^/?]+)(?:\/([^/?]+))?)?(?:\?.*)?$/
const taskActions = new Set(['restore', 'purge', 'duplicate', 'complete', 'reopen', 'skip', 'pause', 'resume'])

function replay(workspace: LocalWorkspace) {
  let view: State = workspace.server
  for (const operation of workspace.queue) {
    try { view = applyTaskOperation(view, operation) }
    catch {
      // A removed destination or task can prevent projection. Keep the saved intent in the queue.
    }
  }
  workspace.view = view
}

function references(operation: TaskOperation) {
  const parent = ['duplicate', 'restore'].includes(operation.action) ? operation.base?.parent_id : null
  return [operation.task_id, parent, operation.data?.parent_id]
    .filter((value): value is string => Boolean(value))
}

function affected(state: State, operation: TaskOperation) {
  const ids = new Set([operation.task_id, ...Object.values(operation.data?.ids ?? {})])
  const root = findTask(state, operation.task_id)
  if (root?.series_id && (['all', 'future'].includes(operation.scope ?? '') || ['pause', 'resume'].includes(operation.action))) {
    for (const task of state.tasks) if (task.series_id === root.series_id) ids.add(task.id)
  }
  if (!['delete', 'restore', 'purge', 'duplicate'].includes(operation.action)
    && !(operation.action === 'patch' && ['list_id', 'category_id', 'parent_id'].some(field => field in (operation.data ?? {})))) {
    return ids
  }
  const children = new Map<string, string[]>()
  for (const task of state.tasks) if (task.parent_id) {
    const siblings = children.get(task.parent_id) ?? []
    siblings.push(task.id)
    children.set(task.parent_id, siblings)
  }
  for (const id of ids) for (const child of children.get(id) ?? []) ids.add(child)
  return ids
}

function append(workspace: LocalWorkspace, operation: TaskOperation) {
  const view = applyTaskOperation(workspace.view, operation)
  const ids = new Set([...affected(workspace.view, operation), ...affected(view, operation)])
  operation.related = relatedVersions(workspace.view, operation, ids)
  const related = new Set([...ids, ...references(operation)])
  const dependsOn = workspace.queue.filter(prior =>
    (prior.affectedIds ?? [...affected(workspace.view, prior)]).some(id => related.has(id))).map(prior => prior.id)
  workspace.queue.push({
    ...operation, attempts: 0, status: 'pending', local: findTask(view, operation.task_id), dependsOn,
    affectedIds: [...ids], projected: Object.fromEntries(view.tasks.filter(task => ids.has(task.id)).map(task => [task.id, task])),
  })
  workspace.view = view
}

function relatedVersions(state: State, operation: TaskOperation, ids = affected(state, operation)) {
  return Object.fromEntries(state.tasks.filter(task => task.id !== operation.task_id && ids.has(task.id)).map(task => [task.id, task]))
}

interface Receipt { changes: Record<string, Task | null>; current?: Record<string, Task | null> }

function acknowledge(workspace: LocalWorkspace, sent: PendingOperation, receipt: Receipt) {
  let predicted: State | undefined
  try { predicted = applyTaskOperation(workspace.server, sent) } catch { /* Server resolved a newer placement. */ }
  const changes = receipt.changes
  const tasks = new Map(workspace.server.tasks.map(task => [task.id, task]))
  for (const [id, changed] of Object.entries(receipt.current ?? changes)) {
    if (changed) tasks.set(id, changed)
    else tasks.delete(id)
  }
  workspace.server = { ...workspace.server, tasks: [...tasks.values()], revision: '' }
  workspace.queue = workspace.queue.filter(operation => operation.id !== sent.id)
  for (const operation of workspace.queue) {
    if (!operation.dependsOn.includes(sent.id)) continue
    operation.dependsOn = operation.dependsOn.filter(id => id !== sent.id)
    if (operation.wire) continue
    function rebase(original: Task) {
      const expected = sent.projected?.[original.id] ?? (predicted ? findTask(predicted, original.id) : sent.task_id === original.id ? sent.local : null)
      const actual = changes[original.id]
      if (!expected || !actual) return original
      const base: Record<string, unknown> = { ...original }
      for (const field of Object.keys(actual) as (keyof Task)[]) {
        // Rebase server-generated values only when this operation saw the predecessor's result.
        if (same(original[field], expected[field]) && (field === 'updated_at' || field === 'created_at'
          || ['completed_at', 'deleted_at', 'skipped_at', 'paused_at', 'series_id'].includes(field)
          || ['create', 'duplicate'].includes(sent.action) && field === 'position')) {
          base[field] = actual[field]
        }
      }
      return base as unknown as Task
    }
    if (operation.base) operation.base = rebase(operation.base)
    if (operation.related) operation.related = Object.fromEntries(Object.entries(operation.related).map(([id, task]) => [id, rebase(task)]))
  }
  replay(workspace)
}

export const useWorkspace = defineStore('workspace', () => {
  const state = ref<State>(emptyState())
  const status = ref<'loading' | 'locked' | 'ready' | 'error'>('loading')
  const offline = ref(false)
  const busy = ref(false)
  const localReady = ref(false)
  const authRequired = ref(false)
  const syncing = ref(false)
  const syncError = ref('')
  const localError = ref('')
  const queue = ref<PendingOperation[]>([])
  const serverTasks = ref<Task[]>([])
  const lastSync = ref<string>()
  const pending = computed(() => queue.value.length)
  const issues = computed(() => queue.value.filter(operation => operation.status !== 'pending'))
  const holder = newTaskId()
  const channel = typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel('mark-it-workspace')
  let owner: string | undefined
  let running: Promise<void> | undefined
  let retryTimer = 0
  let retryDelay = 1000
  let retryAt = 0
  let wakeQueued = false
  let forceQueued = false
  let storageRequested = false

  function retryAfter(delay: number) {
    window.clearTimeout(retryTimer)
    retryTimer = window.setTimeout(() => void refresh(), delay)
  }

  function show(workspace?: LocalWorkspace) {
    owner = workspace?.server.owner
    localReady.value = Boolean(workspace)
    state.value = workspace?.view ?? emptyState()
    queue.value = workspace?.queue ?? []
    serverTasks.value = workspace?.server.tasks ?? []
    lastSync.value = workspace?.lastSync
    if (workspace) status.value = 'ready'
  }

  async function reloadLocal() {
    const { workspace, signedOut, legacyRetired } = await updateLocal((workspace, control) =>
      ({ workspace, signedOut: control.signedOut, legacyRetired: control.legacyRetired }))
    if (workspace) show(workspace)
    else if (owner || signedOut || legacyRetired && status.value === 'ready') {
      show()
      status.value = 'locked'
    }
  }

  channel?.addEventListener('message', () => {
    void reloadLocal().then(() => {
      if (queue.value.some(item => item.status === 'pending')) void refresh()
    }).catch(error => { localError.value = errorMessage(error) })
  })

  async function commit(change: (workspace: LocalWorkspace) => void) {
    try {
      const updated = await updateLocal((workspace, _, save) => {
        if (!workspace || workspace.server.owner !== owner) throw new Error('Войдите в свою учётную запись')
        change(workspace)
        save(workspace)
        return workspace
      })
      show(updated)
      localError.value = ''
      channel?.postMessage('change')
    } catch (error) {
      if (error instanceof DOMException) localError.value = 'Не удалось сохранить изменения на устройстве. Проверьте свободное место.'
      throw error
    }
  }

  async function withLease<T>(change: Parameters<typeof updateLocal<T>>[0]): Promise<T> {
    return updateLocal((workspace, control, save) => {
      if (control.lease?.holder !== holder) throw new Error('Синхронизация выполняется в другой вкладке')
      control.lease.until = Date.now() + 20000
      return change(workspace, control, save)
    })
  }

  function publish(workspace: LocalWorkspace) {
    show(workspace)
    channel?.postMessage('change')
  }

  async function synchronize(browserLock = false) {
    let held = false
    try {
      await reloadLocal()
      if (await updateLocal((_, control) => control.signedOut)) {
        status.value = 'locked'
        return
      }
      const acquired = await updateLocal((_, control) => {
        if (!browserLock && control.lease && control.lease.until > Date.now() && control.lease.holder !== holder) return control.lease.until
        control.lease = { holder, until: Date.now() + 20000 }
        return 0
      })
      held = acquired === 0
      if (!held) { retryAfter(Math.max(150, acquired - Date.now())); return }
      syncing.value = true
      const current = await withLease(workspace => workspace)
      const incoming = await request<ServerState | undefined>(current?.server.revision
        ? '/state?since=' + encodeURIComponent(current.server.revision) : '/state')
      offline.value = false
      authRequired.value = false
      const account = incoming?.owner ?? current?.server.owner
      if (!account) throw new Error('Сервер не вернул рабочую область')
      if (incoming) {
        const saved = await readOwner(account)
        const updated = await withLease((active, control, save) => {
          const existing = active?.server.owner === account ? active : saved
          const result: LocalWorkspace = { server: incoming, queue: existing?.queue ?? [], view: incoming, lastSync: new Date().toISOString() }
          control.owner = account
          control.signedOut = false
          control.legacyRetired = true
          replay(result)
          save(result)
          return result
        })
        publish(updated)
        if (!incoming.settings.timezone) {
          const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone
          await request('/settings', 'PATCH', { timezone })
        }
        if (!storageRequested) {
          storageRequested = true
          void navigator.storage?.persist?.().catch(() => undefined)
        }
      }
      for (let count = 0; count < 100; count++) {
        const entry = await withLease((workspace, _, save) => {
          if (workspace?.server.owner !== account) return
          const blocked = new Set(workspace.queue.map(item => item.id))
          const item = workspace.queue.find(item => item.status === 'pending' && !item.dependsOn.some(id => blocked.has(id)))
          if (!item) return
          item.attempts++
          if (!item.wire) {
            const { id, task_id, action, data, base, related, scope, confirm, force, createdAt } = item
            item.wire = { id, task_id, action, data, base, related, scope, confirm, force, createdAt }
          }
          save(workspace)
          return item
        })
        if (!entry) break
        try {
          const receipt = await request<Receipt>('/sync/tasks', 'POST', { ...entry.wire, owner: account })
          if (!receipt?.changes) throw new Error('Сервер не подтвердил сохранение операции')
          const updated = await withLease((workspace, _, save) => {
            if (workspace?.server.owner !== account) return
            acknowledge(workspace, entry, receipt)
            workspace.lastSync = new Date().toISOString()
            save(workspace)
            return workspace
          })
          if (updated) publish(updated)
        } catch (error) {
          if (!(error instanceof ApiError) || ![400, 404, 409, 410, 413, 422].includes(error.status)) throw error
          const updated = await withLease((workspace, _, save) => {
            if (workspace?.server.owner !== account) return
            const item = workspace.queue.find(item => item.id === entry.id)
            if (!item) return
            item.status = [404, 409, 410].includes(error.status) ? 'conflict' : 'error'
            item.error = error.message
            if (item.status === 'conflict') workspace.server.revision = ''
            save(workspace)
            return workspace
          })
          if (updated) publish(updated)
        }
      }
      const latest = await withLease(workspace => workspace)
      if (latest?.server.owner === account && !latest.server.revision) {
        const snapshot = await request<ServerState>('/state')
        if (snapshot.owner !== account) throw new ApiError(401, 'Сессия изменилась. Войдите снова.')
        const updated = await withLease((workspace, _, save) => {
          if (workspace?.server.owner !== account) return
          workspace.server = snapshot
          workspace.lastSync = new Date().toISOString()
          replay(workspace)
          save(workspace)
          return workspace
        })
        if (updated) publish(updated)
      }
      syncError.value = ''
      window.clearTimeout(retryTimer)
      retryAt = 0
      retryDelay = 1000
      const blocked = new Set(queue.value.map(item => item.id))
      if (queue.value.some(item => item.status === 'pending' && !item.dependsOn.some(id => blocked.has(id)))) wakeQueued = true
    } catch (error) {
      if (error instanceof ApiError && [401, 403].includes(error.status)) {
        authRequired.value = true
        offline.value = false
        if (!owner) status.value = 'locked'
      } else {
        offline.value = error instanceof TypeError || error instanceof DOMException && ['TimeoutError', 'AbortError'].includes(error.name)
        syncError.value = offline.value ? '' : errorMessage(error)
        if (!owner && offline.value) {
          const canReadLegacy = await updateLocal((_, control) => !control.signedOut && !control.legacyRetired).catch(() => false)
          const legacy = canReadLegacy ? await readLegacySnapshot().catch(() => undefined) : undefined
          if (legacy) { state.value = legacy; status.value = 'ready' }
          else status.value = 'error'
        } else if (!owner) status.value = 'error'
        retryAt = Date.now() + retryDelay
        retryAfter(retryDelay)
        retryDelay = Math.min(retryDelay * 2, 60000)
      }
    } finally {
      syncing.value = false
      if (held) await updateLocal((_, control) => {
        if (control.lease?.holder === holder) delete control.lease
      }).catch(() => undefined)
    }
  }

  async function withBrowserLock() {
    if (!navigator.locks) { await synchronize(); return }
    await navigator.locks.request('mark-it-outbox', { ifAvailable: true }, async lock => {
      if (lock) await synchronize(true)
      else {
        try { await reloadLocal() } catch (error) { localError.value = errorMessage(error) }
        if (status.value === 'loading' || pending.value) retryAfter(1200)
      }
    })
  }

  function refresh(force = false): Promise<void> {
    if (running) {
      if (force) { wakeQueued = true; forceQueued = true }
      return running
    }
    if (!force && (Date.now() < retryAt || authRequired.value)) return Promise.resolve()
    running = withBrowserLock().finally(() => {
      running = undefined
      if (wakeQueued) {
        const forced = forceQueued
        wakeQueued = false
        forceQueued = false
        void refresh(forced)
      }
    })
    return running
  }

  async function mutate(path: string, method: string, data?: unknown, headers?: HeadersInit, editorBase?: Task) {
    const match = taskPath.exec(path)
    const isTask = match && ((method === 'POST' && (!match[1] || taskActions.has(match[2])))
      || match[1] && !match[2] && ['DELETE', 'PATCH'].includes(method))
    if (!isTask) {
      if (offline.value || authRequired.value || busy.value) throw new Error('Действие требует связи с сервером и активной сессии')
      busy.value = true
      try {
        if (path === '/auth/logout') {
          if (pending.value && !window.confirm('На устройстве есть несинхронизированные изменения. Они сохранятся до следующего входа. Выйти?')) return
          if (running) await running
          await updateLocal((_, control) => { delete control.owner; delete control.lease; control.signedOut = true })
          show()
          status.value = 'locked'
          authRequired.value = true
          channel?.postMessage('change')
          await request(path, method, data, headers)
        } else {
          await request(path, method, data, headers)
          await refresh(true)
        }
      } finally { busy.value = false }
      return
    }
    await commit(workspace => {
      const params = new URL(path, location.origin).searchParams
      const key = match[1] ?? newTaskId()
      const target = findTask(workspace.view, key)
      const action = match[2] ?? ({ DELETE: 'delete', PATCH: 'patch', POST: 'create' } as const)[method as 'DELETE' | 'PATCH' | 'POST']
      const version = new Headers(headers).get('If-Match')
      if (version && target?.updated_at !== version && !editorBase) throw new Error('Задача изменилась. Откройте её снова.')
      const operation: TaskOperation = {
        id: newTaskId(), task_id: key, action: action as TaskAction,
        data: action === 'duplicate' ? { ids: createDuplicateIds(workspace.view, key) } : data === undefined ? undefined : clone(data as TaskPatch),
        base: editorBase ? clone(editorBase) : target,
        scope: params.get('scope') === 'all' ? 'all' : params.get('scope') === 'future' ? 'future' : 'current',
        confirm: params.get('confirm') === 'true', createdAt: new Date().toISOString(),
      }
      append(workspace, operation)
    })
    void scheduleBackground()
    if (running) wakeQueued = true
    void refresh()
  }

  async function signIn(credentials: { username: string; password: string }) {
    await request('/auth/login', 'POST', credentials)
    await updateLocal((_, control) => { control.signedOut = false })
    authRequired.value = false
    if (running) await running
    await refresh(true)
  }

  async function scheduleBackground() {
    try {
      const registration = await navigator.serviceWorker?.getRegistration() as
        (ServiceWorkerRegistration & { sync?: { register(tag: string): Promise<void> } }) | undefined
      await registration?.sync?.register('mark-it-outbox')
    } catch { /* Foreground retry remains active. */ }
  }

  async function resolveIssue(id: string, choice: 'server' | 'local' | 'copy' | 'retry', placement?: TaskPatch, takeServer: string[] = []) {
    await commit(workspace => {
      const index = workspace.queue.findIndex(item => item.id === id)
      const item = workspace.queue[index]
      if (!item || item.status === 'pending') return
      if (choice === 'retry') { item.status = 'pending'; item.error = undefined; return }
      const target = findTask(workspace.server, item.task_id)
      const data = { ...Object.fromEntries(Object.entries(item.data ?? {}).filter(([field]) => !takeServer.includes(field))), ...placement }
      if (choice === 'server' || choice === 'local' && item.action === 'patch' && !Object.keys(data).length) {
        workspace.queue.splice(index, 1)
        for (const successor of workspace.queue) successor.dependsOn = successor.dependsOn.filter(value => value !== id)
      } else {
        if (choice === 'local' && (!target || target.deleted_at && !['restore', 'purge', 'delete'].includes(item.action)) && item.action !== 'create') {
          throw new Error('Исходная задача удалена. Восстановите её как новую.')
        }
        const savedTask = item.local
        if (choice === 'copy' && !savedTask) throw new Error('Локальная версия задачи недоступна')
        const taskCopy = savedTask && {
          title: savedTask.title, description: savedTask.description, planned_date: savedTask.planned_date, planned_time: savedTask.planned_time,
          deadline: savedTask.deadline, priority: savedTask.priority, recurrence: savedTask.recurrence, reminders: savedTask.reminders ?? [],
          category_id: savedTask.category_id, list_id: savedTask.list_id, parent_id: null,
        }
        const replacement: PendingOperation = {
          ...item, id: newTaskId(), status: 'pending', attempts: 0, wire: undefined, error: undefined,
          base: choice === 'copy' ? null : target, force: false,
          task_id: choice === 'copy' ? newTaskId() : item.task_id,
          action: choice === 'copy' ? 'create' : item.action,
          data: choice === 'copy' ? { ...taskCopy, ...placement } : data,
        }
        if (choice === 'copy') replacement.affectedIds = [replacement.task_id]
        replacement.related = relatedVersions(workspace.server, replacement)
        replacement.projected = undefined
        workspace.queue[index] = replacement
        for (const successor of workspace.queue.slice(index + 1)) {
          successor.dependsOn = successor.dependsOn.map(value => value === id ? replacement.id : value)
          if (choice === 'copy') {
            if (successor.task_id === item.task_id) successor.task_id = replacement.task_id
            successor.affectedIds = successor.affectedIds?.map(value => value === item.task_id ? replacement.task_id : value)
            if (successor.base?.id === item.task_id) successor.base = { ...successor.base, id: replacement.task_id }
            if (successor.data?.parent_id === item.task_id) successor.data = { ...successor.data, parent_id: replacement.task_id }
          }
        }
      }
      replay(workspace)
    })
    void refresh(true)
  }

  return { state, status, offline, busy, localReady, authRequired, syncing, syncError, localError,
    pending, issues, lastSync, serverTasks, refresh, mutate, resolveIssue, signIn }
})
