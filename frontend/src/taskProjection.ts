import type { Recurrence, Reminder, State, Task, TaskPatch } from './types'

export type TaskAction = 'create' | 'patch' | 'delete' | 'complete' | 'reopen' | 'restore' | 'purge' | 'skip' | 'pause' | 'resume' | 'duplicate'

export interface TaskOperation {
  id: string
  task_id: string
  action: TaskAction
  data?: TaskPatch & { ids?: Record<string, string> }
  base: Task | null
  related?: Record<string, Task>
  scope?: 'current' | 'future' | 'all'
  confirm?: boolean
  force?: boolean
  createdAt: string
}

type StoredTask = Task & {
  deleted_by?: string | null
  occurrence?: string | null
  generated_from?: string
  occurrence_number?: number
}

export function newTaskId() {
  // getRandomValues is also available on installations served over HTTP on a LAN.
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 15) | 64
  bytes[8] = (bytes[8] & 63) | 128
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}

function descendants(tasks: Map<string, StoredTask>, root: string) {
  const children = new Map<string, StoredTask[]>()
  for (const task of tasks.values()) {
    if (!task.parent_id) continue
    const siblings = children.get(task.parent_id) ?? []
    siblings.push(task)
    children.set(task.parent_id, siblings)
  }
  const result = [...children.get(root) ?? []]
  const seen = new Set([root])
  for (const task of result) {
    if (seen.has(task.id)) throw new Error('Обнаружен цикл подзадач')
    seen.add(task.id)
    for (const child of children.get(task.id) ?? []) result.push(child)
  }
  return result
}

function liveTree(tasks: Map<string, StoredTask>, root: StoredTask) {
  const active = new Set([root.id])
  const result = [root]
  for (const child of descendants(tasks, root.id)) {
    if (!child.deleted_at && child.parent_id && active.has(child.parent_id)) {
      result.push(child)
      active.add(child.id)
    }
  }
  return result
}

export function createDuplicateIds(state: State, taskId: string): Record<string, string> {
  const tasks = new Map(state.tasks.map(task => [task.id, task]))
  const root = tasks.get(taskId)
  if (!root || root.deleted_at) throw new Error('Задача недоступна')
  return Object.fromEntries(liveTree(tasks, root).map(task => [task.id, newTaskId()]))
}

function place(state: State, tasks: Map<string, StoredTask>, task: StoredTask): StoredTask {
  const seen = new Set([task.id])
  let ancestorId = task.parent_id
  while (ancestorId) {
    const parent = tasks.get(ancestorId)
    if (!parent || parent.deleted_at || seen.has(ancestorId)) throw new Error('Недопустимая родительская задача')
    seen.add(ancestorId)
    ancestorId = parent.parent_id
  }
  const parent = task.parent_id ? tasks.get(task.parent_id) : undefined
  let { category_id, list_id } = parent ?? task
  if (list_id) {
    const list = state.lists.find(item => item.id === list_id && !item.deleted_at)
    if (!list?.category_id) throw new Error('Список недоступен')
    category_id = list.category_id
  }
  if (category_id && !state.categories.some(item => item.id === category_id && !item.deleted_at)) throw new Error('Категория недоступна')
  const title = task.title.trim()
  if (!title) throw new Error('Укажите название задачи')
  if (title.length > 500) throw new Error('Название задачи должно содержать до 500 символов')
  if (task.recurrence?.frequency && !task.planned_date) throw new Error('Для повторения назначьте дату')
  return { ...task, title, list_id, category_id }
}

function nextPosition(tasks: Map<string, StoredTask>) {
  let last = -Infinity
  for (const task of tasks.values()) last = Math.max(last, task.position)
  return tasks.size ? last + 1 : 0
}

function createTask(id: string, position: number, timestamp: string, data: TaskPatch, seriesId: string): StoredTask {
  const task: StoredTask = {
    title: '', description: '', category_id: null, list_id: null, parent_id: null,
    planned_date: null, planned_time: null, deadline: null, priority: 0, position,
    recurrence: null, reminders: [], ...data,
    id, created_at: timestamp, updated_at: timestamp, completed_at: null, deleted_at: null,
  }
  task.position ??= position
  if (task.recurrence?.frequency) {
    task.series_id = seriesId
    task.occurrence = task.planned_date
    task.occurrence_number = 1
  }
  return task
}

function applyPatch(task: StoredTask, patch: TaskPatch, stamp: string) {
  const updated = { ...task, ...patch, updated_at: stamp }
  if ('category_id' in patch && !('list_id' in patch) && patch.category_id !== task.category_id) updated.list_id = null
  return updated
}

const nonPropagatingFields = new Set(['planned_date', 'position', 'deadline', 'reminders', 'parent_id', 'recurrence'])

function comparableRule(rule: Partial<Recurrence> | null | undefined) {
  if (!rule?.frequency) return null
  return {
    frequency: rule.frequency, mode: rule.mode ?? 'schedule', interval: rule.interval ?? 1,
    weekdays: rule.weekdays?.length ? [...new Set(rule.weekdays)].sort() : undefined,
    month_day: rule.month_day ?? undefined, ordinal: rule.ordinal ?? undefined,
    dates: rule.dates?.length ? [...new Set(rule.dates)].sort() : undefined,
    until: rule.until || undefined, count: rule.count ?? undefined,
  }
}

function sameRule(left: Task['recurrence'], right: TaskPatch['recurrence']) {
  return JSON.stringify(comparableRule(left)) === JSON.stringify(comparableRule(right))
}

function comparableReminders(reminders: Reminder[] | null | undefined) {
  return (reminders ?? []).map(reminder => ({
    kind: reminder.kind, minutes_before: reminder.minutes_before ?? 0,
    at: reminder.at?.slice(0, 16), daily: reminder.daily ?? false,
  }))
}

export function changedTaskFields(task: Task, patch: TaskPatch): TaskPatch {
  return Object.fromEntries(Object.entries(patch).filter(([name, value]) => {
    if (name === 'recurrence') return !sameRule(task.recurrence, patch.recurrence)
    if (name === 'reminders') return JSON.stringify(comparableReminders(task.reminders)) !== JSON.stringify(comparableReminders(patch.reminders))
    if (name === 'planned_time') return task.planned_time?.slice(0, 5) !== patch.planned_time?.slice(0, 5)
    return task[name as keyof Task] !== value
  }))
}

export function applyTaskOperation(state: State, operation: TaskOperation): State {
  const { task_id: id, action, data = {}, createdAt: stamp } = operation
  const { ids, completed_at, ...patch } = data
  const tasks = new Map<string, StoredTask>(state.tasks.map(task => [task.id, task]))
  const original = tasks.get(id)

  const write = (task: StoredTask) => tasks.set(task.id, task)
  function save(task: StoredTask) {
    const previous = tasks.get(task.id)
    const next = place(state, tasks, task)
    write(next)
    if (previous && (previous.category_id !== next.category_id || previous.list_id !== next.list_id)) {
      for (const child of descendants(tasks, task.id)) {
        write({ ...child, category_id: next.category_id, list_id: next.list_id, updated_at: stamp })
      }
    }
    return next
  }
  function complete(task: StoredTask, skipped = false) {
    if (skipped && !task.recurrence?.frequency) throw new Error('У задачи нет повторения')
    if (!skipped && !operation.confirm && descendants(tasks, task.id).some(child => !child.deleted_at && !child.completed_at && !child.skipped_at)) {
      throw new Error('У задачи остались открытые подзадачи')
    }
    if (!task.completed_at && !task.skipped_at) write({ ...task, [skipped ? 'skipped_at' : 'completed_at']: stamp, updated_at: stamp })
  }
  function reopen(task: StoredTask) {
    for (const child of tasks.values()) {
      if (child.generated_from !== task.id || !child.occurrence_number) continue
      if (child.completed_at || child.skipped_at || child.deleted_at || child.updated_at !== child.created_at || descendants(tasks, child.id).length) {
        throw new Error('Следующее повторение уже изменено')
      }
      tasks.delete(child.id)
    }
    write({ ...task, completed_at: null, skipped_at: null, updated_at: stamp })
  }

  if (action === 'create') {
    if (completed_at) throw new Error('Создайте задачу перед её завершением')
    if (!original) save(createTask(id, nextPosition(tasks), stamp, patch, operation.id))
    return { ...state, tasks: [...tasks.values()] }
  }
  if (!original || (original.deleted_at && !['delete', 'restore', 'purge'].includes(action))) throw new Error('Задача недоступна')
  if (action === 'patch') {
    const next = applyPatch(original, patch, stamp)
    next.position ??= nextPosition(tasks)
    if (!original.series_id && next.recurrence?.frequency) {
      next.series_id = operation.id
      next.occurrence = next.planned_date
      next.occurrence_number = 1
    }
    const changedRule = 'recurrence' in patch && !sameRule(original.recurrence, patch.recurrence)
    if ((!operation.scope || operation.scope === 'current') && original.recurrence?.mode === 'completion' && changedRule) {
      throw new Error('Для изменения правила серии после выполнения выберите этот и следующие экземпляры')
    }
    if (original.series_id && operation.scope && operation.scope !== 'current' && 'recurrence' in patch && !next.recurrence?.frequency) next.series_id = null
    const updated = save(next)
    if (original.series_id && operation.scope && operation.scope !== 'current') {
      const propagating = Object.fromEntries(Object.entries(patch).filter(([key, value]) =>
        !nonPropagatingFields.has(key) && value !== original[key as keyof Task]))
      const boundary = original.occurrence ?? original.planned_date ?? ''
      for (const member of [...tasks.values()]) {
        if (member.id === id || member.series_id !== original.series_id || member.deleted_at || member.completed_at || member.skipped_at) continue
        if (operation.scope === 'future' && (member.occurrence ?? member.planned_date ?? '') < boundary) continue
        if (Object.keys(propagating).length) save(applyPatch(member, propagating, stamp))
        if (changedRule && member.generated_from && member.updated_at === member.created_at && !descendants(tasks, member.id).length) {
          write({ ...tasks.get(member.id)!, deleted_at: stamp, deleted_by: member.id, series_id: null, recurrence: null })
        }
      }
    }
    if (completed_at) complete(updated)
    else if (completed_at === null) reopen(updated)
  }
  if (action === 'complete' || action === 'skip') complete(original, action === 'skip')
  if (action === 'reopen') reopen(original)
  if (action === 'delete') {
    for (const task of [original, ...descendants(tasks, id)]) {
      if (!task.deleted_at) write({ ...task, deleted_at: stamp, deleted_by: id })
    }
  }
  if (action === 'restore' || action === 'purge') {
    if (!original.deleted_at || original.deleted_by !== id) throw new Error('Сначала восстановите или удалите объект, который помещён в корзину вместе с содержимым')
    if (action === 'restore') {
      place(state, tasks, original)
      for (const task of tasks.values()) {
        if (task.deleted_by === id) write({ ...task, deleted_at: null, deleted_by: null })
      }
    } else {
      for (const task of [original, ...descendants(tasks, id)]) tasks.delete(task.id)
    }
  }
  if (action === 'pause' || action === 'resume') {
    if (!original.series_id) throw new Error('У задачи нет повторения')
    for (const task of tasks.values()) {
      if (task.series_id === original.series_id) write({ ...task, paused_at: action === 'pause' ? stamp : null })
    }
  }
  if (action === 'duplicate') {
    const tree = liveTree(tasks, original)
    if (!ids || tree.some(task => !ids[task.id])) throw new Error('Состав подзадач изменён')
    for (const source of tree) {
      const copyId = ids[source.id]
      if (tasks.has(copyId)) continue
      const { title, description, category_id, list_id, parent_id, planned_date, planned_time, deadline, priority, recurrence, reminders } = source
      save(createTask(copyId, nextPosition(tasks), stamp, {
        title, description, category_id, list_id, parent_id: parent_id && ids[parent_id] || parent_id,
        planned_date, planned_time, deadline, priority, recurrence, reminders,
      }, copyId))
    }
  }
  return { ...state, tasks: [...tasks.values()] }
}
