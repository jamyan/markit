<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  Archive, ArrowDown, ArrowRight, ArrowUp, Bell, CalendarDays, CalendarRange, Check, ChevronDown, ChevronLeft, ChevronRight,
  CircleCheck, ClipboardList, FolderPlus, Inbox, ListTodo, Menu, Moon, Plus, Repeat2, Search, Settings, SlidersHorizontal, Sun, Trash2, X,
} from 'lucide-vue-next'
import { addDays, dateKey, formatDay, formatTaskTime, nextMonday, taskDateStatus } from './dates'
import { folderIcon } from './icons'
import { useWorkspace } from './store'
import type { Folder, Task, TaskPatch } from './types'
import IconPicker from './IconPicker.vue'
import TaskEditor from './TaskEditor.vue'
import TaskRow from './TaskRow.vue'
import SettingsPane from './SettingsPane.vue'
import SyncStatus from './SyncStatus.vue'

const nav = [
  { key: 'today', label: 'Сегодня', icon: Sun }, { key: 'tomorrow', label: 'Завтра', icon: ArrowRight },
  { key: 'week', label: 'Следующие 7 дней', icon: CalendarRange }, { key: 'calendar', label: 'Календарь', icon: CalendarDays },
  { key: 'inbox', label: 'Входящие', icon: Inbox }, { key: 'all', label: 'Все задачи', icon: ListTodo },
  { key: 'planning', label: 'Вечернее планирование', icon: Moon }, { key: 'recurring', label: 'Повторяющиеся', icon: Repeat2 },
]
const tools = [
  { key: 'notifications', label: 'Уведомления', icon: Bell }, { key: 'completed', label: 'Выполненные', icon: CircleCheck },
  { key: 'archive', label: 'Архив', icon: Archive }, { key: 'trash', label: 'Корзина', icon: Trash2 }, { key: 'settings', label: 'Настройки', icon: Settings },
]
const route = useRoute()
const router = useRouter()
const workspace = useWorkspace()
const section = computed(() => String(route.params.section || 'today'))
const completionDisplay = computed(() => workspace.state.settings.completed_today || 'collapsed')
const numericDates = computed(() => workspace.state.settings.date_format === 'numeric')
const twelveHour = computed(() => workspace.state.settings.time_format === '12h')
const firstWeekday = computed(() => [0, 1, 6].includes(Number(workspace.state.settings.first_weekday))
  ? Number(workspace.state.settings.first_weekday) : 1)
const weekdayLabels = computed(() => Array.from({ length: 7 }, (_, index) =>
  ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'][(firstWeekday.value + index) % 7]))
const selected = computed(() => workspace.state.tasks.find(task => task.id === route.query.task))
const group = computed(() => section.value.startsWith('category-') ? workspace.state.categories.find(item => item.id === section.value.slice(9))
  : section.value.startsWith('list-') ? workspace.state.lists.find(item => item.id === section.value.slice(5)) : undefined)
const label = computed(() => group.value?.name || [...nav, ...tools].find(item => item.key === section.value)?.label || 'Задачи')
const subtitle = computed(() => section.value === 'today' ? formatDay(today.value, { weekday: 'long', month: 'long', day: 'numeric' })
  : section.value === 'tomorrow' || section.value === 'planning' ? formatDay(tomorrow.value, { weekday: 'long', month: 'long', day: 'numeric' }) : '')
const now = ref(new Date())
const timezone = computed(() => String(workspace.state.settings.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone))
const today = computed(() => dateKey(now.value, timezone.value))
const tomorrow = computed(() => addDays(today.value, 1))
const drawer = ref(false)
const login = ref({ username: '', password: '' })
const loginError = ref('')
const quick = ref('')
const quickInput = ref<HTMLInputElement>()
const searchField = ref<HTMLInputElement>()
const search = ref('')
const filterOpen = ref(false)
const filters = ref({ status: '', priority: '', category: '', list: '', planned: '', deadline: '', reminders: false, children: false, recurring: false })
const sort = ref('position')
const selecting = ref(false)
const checked = ref(new Set<string>())
const collapsed = ref(new Set<string>(JSON.parse(localStorage.getItem('mark-folders') || '[]')))
const openTrees = ref(new Set<string>())
const calendarMode = ref<'day' | 'week' | 'month'>('month')
const calendarDay = ref(dateKey())
const dragged = ref<Task>()
const draggedFolder = ref<Folder>()
const toast = ref('')
const undo = ref<(() => Promise<void>) | undefined>()
const menu = ref<{ task: Task; x: number; top: number; bottom: number }>()
const menuPanel = ref<HTMLElement>()
const customDate = ref('')
const contextDate = ref(false)
const groupEditor = ref<{ collection: 'categories' | 'lists'; id?: string; name: string; icon: string; color: string; category_id?: string }>()
const deleteGroup = ref<{ item: Folder; collection: 'categories' | 'lists'; strategy: string; target: string }>()
let toastTimer = 0
let refreshTimer = 0

const categories = computed(() => workspace.state.categories.filter(item => !item.archived_at && !item.deleted_at).sort((a, b) => a.position - b.position))
const lists = computed(() => workspace.state.lists.filter(item => !item.archived_at && !item.deleted_at && categories.value.some(category => category.id === item.category_id)).sort((a, b) => a.position - b.position))
const lookup = computed(() => new Map([...workspace.state.categories, ...workspace.state.lists].map(item => [item.id, item.name])))
const active = computed(() => workspace.state.tasks.filter(task => !task.deleted_at && !task.completed_at && !task.skipped_at
  && (!task.category_id || categories.value.some(item => item.id === task.category_id))
  && (!task.list_id || lists.value.some(item => item.id === task.list_id))))
const archivedGroups = computed(() => [...workspace.state.categories, ...workspace.state.lists].filter(item => item.archived_at && !item.deleted_at))
const trashedGroups = computed(() => [...workspace.state.categories, ...workspace.state.lists].filter(item => item.deleted_at))
const overdue = (task: Task) => {
  const result = taskDateStatus(task.planned_date, task.deadline, today.value)
  return Boolean(result.planDays || result.deadlineDays)
}
const inbox = (task: Task) => !task.category_id && !task.list_id
const activeToday = computed(() => active.value.filter(task => task.planned_date === today.value))
const completedToday = computed(() => workspace.state.tasks.filter(task => !task.deleted_at && task.completed_at && dateKey(new Date(task.completed_at), timezone.value) === today.value))
const unread = computed(() => workspace.state.notifications.filter(item => !item.read_at).length)
const folderCount = (item: Folder) => active.value.filter(task => item.category_id ? task.list_id === item.id : task.category_id === item.id).length
const folderName = (task: Task) => lookup.value.get(task.list_id || task.category_id || '')
const children = computed(() => {
  const result = new Map<string, Task[]>()
  for (const task of workspace.state.tasks) {
    if (!task.parent_id || task.deleted_at) continue
    const items = result.get(task.parent_id) || []
    items.push(task)
    result.set(task.parent_id, items)
  }
  return result
})

const listSection = computed(() => !['settings', 'notifications', 'archive', 'calendar'].includes(section.value))
const canCreate = computed(() => listSection.value && !['trash', 'completed'].includes(section.value) && workspace.localReady)
const searchFolders = computed(() => search.value.trim() ? [...categories.value, ...lists.value].filter(item => item.name.toLocaleLowerCase().includes(search.value.trim().toLocaleLowerCase())) : [])
const matches = (task: Task) => {
  const term = search.value.trim().toLocaleLowerCase()
  const settings = filters.value
  return (!term || [task.title, task.description, folderName(task), lookup.value.get(task.category_id || '')].some(value => value?.toLocaleLowerCase().includes(term)))
    && (!settings.priority || task.priority === Number(settings.priority))
    && (!settings.status || (settings.status === 'completed') === Boolean(task.completed_at || task.skipped_at))
    && (!settings.category || settings.category === task.category_id)
    && (!settings.list || settings.list === task.list_id)
    && (!settings.planned || settings.planned === task.planned_date)
    && (!settings.deadline || settings.deadline === task.deadline?.slice(0, 10))
    && (!settings.reminders || Boolean(task.reminders?.length))
    && (!settings.recurring || Boolean(task.recurrence?.frequency || task.series_id))
    && (!settings.children || Boolean(children.value.get(task.id)?.length))
}
const compare = (a: Task, b: Task) => {
  if (sort.value === 'title') return a.title.localeCompare(b.title, 'ru')
  if (sort.value === 'priority') return b.priority - a.priority || a.position - b.position
  if (['planned_date', 'deadline', 'created_at', 'completed_at'].includes(sort.value)) {
    const field = sort.value as 'planned_date' | 'deadline' | 'created_at' | 'completed_at'
    const first = a[field] ?? '9999'
    const second = b[field] ?? '9999'
    return first.localeCompare(second) || a.position - b.position
  }
  return a.position - b.position || a.created_at.localeCompare(b.created_at)
}
const blocks = computed(() => {
  const items = active.value
  const completed = workspace.state.tasks.filter(task => !task.deleted_at && (task.completed_at || task.skipped_at))
  const choose = (predicate: (task: Task) => boolean) => (filters.value.status === 'completed' ? completed : items).filter(predicate)
  switch (section.value) {
    case 'today': return [
      { key: 'overdue', name: 'Просроченные', items: items.filter(overdue) },
      { key: 'today', name: 'Запланировано', items: activeToday.value.filter(task => !overdue(task)), date: today.value },
      { key: 'done', name: 'Выполнено сегодня', items: completedToday.value, fold: true },
    ]
    case 'tomorrow': return [{ key: 'tomorrow', name: 'Запланировано', items: choose(task => task.planned_date === tomorrow.value), date: tomorrow.value }]
    case 'week': return Array.from({ length: 7 }, (_, index) => {
      const day = addDays(today.value, index)
      return { key: day, name: formatDay(day, { weekday: 'long', month: 'long', day: 'numeric' }), date: day, items: choose(task => task.planned_date === day) }
    })
    case 'inbox': return [{ key: 'inbox', name: 'Задачи', items: choose(inbox) }]
    case 'planning': return [
      { key: 'tomorrow', name: 'Завтра', items: items.filter(task => task.planned_date === tomorrow.value), date: tomorrow.value },
      { key: 'today', name: 'Невыполненные сегодня', items: activeToday.value.filter(task => !overdue(task)), date: today.value },
      { key: 'overdue', name: 'Просроченные', items: items.filter(task => overdue(task) && task.planned_date !== tomorrow.value) },
      { key: 'inbox', name: 'Входящие без даты', items: items.filter(task => inbox(task) && !task.planned_date && !overdue(task)) },
    ]
    case 'recurring': return [{ key: 'recurring', name: 'Активные экземпляры', items: items.filter(task => task.recurrence?.frequency || task.series_id) }]
    case 'completed': return [{ key: 'done', name: 'История', items: completed }]
    case 'trash': return [{ key: 'trash', name: 'Удалённые задачи', items: workspace.state.tasks.filter(task => task.deleted_at) }]
    default: return [{ key: 'tasks', name: 'Задачи', items: section.value.startsWith('category-')
      ? choose(task => task.category_id === group.value?.id) : section.value.startsWith('list-')
        ? choose(task => task.list_id === group.value?.id) : choose(() => true) }]
  }
})

function rows(tasks: Task[]) {
  const visible = tasks.filter(matches).sort(compare)
  const ids = new Set(visible.map(task => task.id))
  const result: { task: Task; depth: number }[] = []
  const visited = new Set<string>()
  function visit(task: Task, depth: number) {
    if (visited.has(task.id)) return
    visited.add(task.id)
    result.push({ task, depth })
    if (!openTrees.value.has(task.id) && !search.value.trim()) return
    for (const child of [...(children.value.get(task.id) || [])].sort(compare)) if (ids.has(child.id)) visit(child, depth + 1)
  }
  for (const task of visible) if (!task.parent_id || !ids.has(task.parent_id)) visit(task, 0)
  return result
}
const calendarDays = computed(() => {
  const date = calendarDay.value
  const first = calendarMode.value === 'month' ? `${date.slice(0, 7)}-01` : date
  const offset = calendarMode.value === 'day' ? 0 : (new Date(first).getUTCDay() - firstWeekday.value + 7) % 7
  return Array.from({ length: calendarMode.value === 'day' ? 1 : calendarMode.value === 'week' ? 7 : 42 }, (_, index) => {
    const key = addDays(first, index - offset)
    return { key, items: active.value.filter(task => task.planned_date === key && matches(task)).sort(compare) }
  })
})

function navigate(key: string) {
  drawer.value = false
  menu.value = undefined
  void router.push('/' + key)
}
watch(() => workspace.status, status => {
  const start = workspace.state.settings.start_view
  if (status === 'ready' && route.path === '/' && !Object.keys(route.query).length
      && typeof start === 'string' && nav.some(item => item.key === start) && start !== 'today') {
    void router.replace('/' + start)
  }
})
function openTask(id?: string) {
  void router.push({ path: route.path, query: id ? { task: id } : {} })
}
function alert(text: string, callback?: () => Promise<void>) {
  toast.value = text
  undo.value = callback
  clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => { toast.value = ''; undo.value = undefined }, callback ? 12000 : 5000)
}
async function safely(operation: () => Promise<void>) {
  try { await operation(); return true }
  catch (error) { alert(error instanceof Error ? error.message : 'Не удалось выполнить действие'); return false }
}
async function authenticate() {
  loginError.value = ''
  try {
    await workspace.signIn(login.value)
    login.value.password = ''
    if (workspace.status === 'locked') loginError.value = 'Не удалось создать сессию'
  } catch (error) { loginError.value = error instanceof Error ? error.message : 'Не удалось войти' }
}
async function logout() {
  await safely(async () => { await workspace.mutate('/auth/logout', 'POST'); navigate('today') })
}
async function create(title = quick.value, parent?: Task, forcedDate?: string) {
  if (!title.trim()) return
  const date = forcedDate ?? (section.value === 'today' ? today.value : ['tomorrow', 'planning'].includes(section.value) ? tomorrow.value : null)
  const patch: TaskPatch = { title: title.trim(), planned_date: parent ? null : date, parent_id: parent?.id ?? null,
    list_id: parent?.list_id ?? (group.value?.category_id ? group.value.id : null), category_id: parent?.category_id ?? group.value?.category_id ?? group.value?.id ?? null }
  if (await safely(() => workspace.mutate('/tasks', 'POST', patch)) && !parent) quick.value = ''
}
const taskPath = (task: Task) => '/tasks/' + task.id
async function update(task: Task, patch: TaskPatch, scope?: string, base?: Task) {
  const path = taskPath(task) + (scope && scope !== 'current' ? '?scope=' + encodeURIComponent(scope) : '')
  return safely(() => workspace.mutate(path, 'PATCH', patch, { 'If-Match': base?.updated_at ?? task.updated_at }, base))
}
const editorRevision = ref(0)
async function saveTask(patch: TaskPatch, scope?: string, base?: Task) {
  const original = selected.value
  if (!Object.keys(patch).length) return
  if (original && await update(original, patch, scope, base)) {
    editorRevision.value++
    const moved = ['category_id', 'list_id', 'parent_id'].some(field => field in patch)
    alert('Задача сохранена', moved ? () => workspace.mutate(taskPath(original), 'PATCH', {
      category_id: original.category_id, list_id: original.list_id, parent_id: original.parent_id,
    }) : undefined)
  }
}
async function complete(task: Task) {
  if (!workspace.localReady) return
  const complete = !(task.completed_at || task.skipped_at)
  const descendants = [...(children.value.get(task.id) ?? [])]
  const seen = new Set<string>()
  let unfinished = 0
  while (descendants.length) {
    const child = descendants.pop()!
    if (seen.has(child.id)) continue
    seen.add(child.id)
    if (!child.completed_at) unfinished++
    descendants.push(...(children.value.get(child.id) || []))
  }
  if (complete && unfinished && !window.confirm(`Осталось подзадач: ${unfinished}. Завершить задачу?`)) return
  if (!await safely(() => workspace.mutate(taskPath(task) + (complete ? '/complete?confirm=true' : '/reopen'), 'POST'))) return
  alert(complete ? 'Задача выполнена' : 'Задача возвращена в работу', () => workspace.mutate(taskPath(task) + (complete ? '/reopen' : '/complete?confirm=true'), 'POST'))
  if (complete && task.parent_id) {
    const parent = active.value.find(item => item.id === task.parent_id)
    if (parent && children.value.get(parent.id)?.every(child => child.completed_at) && window.confirm('Все подзадачи выполнены. Завершить родительскую задачу?')) await completeParent(parent)
  }
}
async function completeParent(task: Task) { await complete(task) }
async function taskAction(task: Task, action: string) {
  menu.value = undefined
  if (action === 'purge' && !window.confirm('Удалить задачу без возможности восстановления?')) return
  if (action === 'delete') {
    if (await safely(() => workspace.mutate(taskPath(task), 'DELETE'))) {
      if (selected.value?.id === task.id) openTask()
      alert('Задача в корзине', () => workspace.mutate(taskPath(task) + '/restore', 'POST'))
    }
  } else await safely(() => workspace.mutate(taskPath(task) + '/' + action, 'POST'))
}
async function postpone(task: Task, date: string | null) {
  menu.value = undefined
  if (date === task.planned_date) return
  if (await update(task, { planned_date: date })) alert('Дата задачи изменена', () => workspace.mutate(taskPath(task), 'PATCH', { planned_date: task.planned_date }))
}
function openMenu(task: Task, event: MouseEvent) {
  if (!workspace.localReady) return
  const anchor = event.currentTarget instanceof HTMLButtonElement ? event.currentTarget.getBoundingClientRect() : null
  customDate.value = task.planned_date || today.value
  contextDate.value = false
  menu.value = { task, x: anchor?.left ?? event.clientX,
    top: anchor?.top ?? event.clientY, bottom: anchor?.bottom ?? event.clientY }
  void nextTick(placeMenu)
}
function placeMenu() {
  const panel = menuPanel.value
  const anchor = menu.value
  if (!panel || !anchor) return
  const viewport = window.visualViewport
  const left = (viewport?.offsetLeft ?? 0) + 8
  const top = (viewport?.offsetTop ?? 0) + 8
  const width = Math.max(0, (viewport?.width ?? window.innerWidth) - 16)
  const height = Math.max(0, (viewport?.height ?? window.innerHeight) - 16)
  panel.style.maxWidth = `${width}px`
  panel.style.maxHeight = `${height}px`
  const { width: menuWidth, height: menuHeight } = panel.getBoundingClientRect()
  const bottom = top + height
  const preferredTop = anchor.bottom + menuHeight <= bottom ? anchor.bottom : anchor.top - menuHeight
  panel.style.left = `${Math.max(left, Math.min(anchor.x, left + width - menuWidth))}px`
  panel.style.top = `${Math.max(top, Math.min(preferredTop, bottom - menuHeight))}px`
}
watch(contextDate, () => void nextTick(placeMenu))
const quickDates = computed(() => [
  ['Сегодня', today.value], ['Завтра', tomorrow.value], ['Послезавтра', addDays(today.value, 2)],
  ['Через неделю', addDays(today.value, 7)], ['Следующий понедельник', nextMonday(today.value)], ['Без даты', null],
] as const)
function markChecked(id: string) { if (!checked.value.delete(id)) checked.value.add(id) }
async function bulk(action: 'tomorrow' | 'complete' | 'delete') {
  const ids = [...checked.value]
  if (action === 'delete' && !window.confirm(`Переместить выбранные задачи в корзину? ${ids.length}`)) return
  for (const id of ids) {
    const task = workspace.state.tasks.find(item => item.id === id)
    if (!task) continue
    if (action === 'tomorrow') await postpone(task, tomorrow.value)
    else if (action === 'complete' && !task.completed_at) await complete(task)
    else if (action === 'delete') await taskAction(task, action)
  }
  checked.value.clear()
  selecting.value = false
}
async function reorder(source: Task, target: Task, before: boolean) {
  if (source.id === target.id || source.parent_id !== target.parent_id || sort.value !== 'position') return
  const positions = active.value.filter(item => item.parent_id === target.parent_id && item.id !== source.id).sort(compare)
  const index = positions.findIndex(item => item.id === target.id) + (before ? 0 : 1)
  const left = positions[index - 1]?.position
  const right = positions[index]?.position
  const position = right === undefined ? (left ?? 0) + 1024 : left === undefined ? right - 1024 : (left + right) / 2
  await update(source, { position })
}
function drag(event: DragEvent, task: Task) {
  dragged.value = task
  event.dataTransfer?.setData('text/plain', task.id)
}
async function drop(event: DragEvent, target: Task, date?: string) {
  event.preventDefault()
  const source = dragged.value
  dragged.value = undefined
  if (!source || source.id === target.id) return
  if (date && source.planned_date !== date) await postpone(source, date)
  else if (event.currentTarget instanceof HTMLElement) {
    const bounds = event.currentTarget.getBoundingClientRect()
    await reorder(source, target, event.clientY < bounds.top + bounds.height / 2)
  }
}
async function dropDate(date?: string) {
  const task = dragged.value
  dragged.value = undefined
  if (task && date) await postpone(task, date)
}
async function touchDrop(event: PointerEvent) {
  const source = dragged.value
  dragged.value = undefined
  if (!source) return
  const hit = document.elementFromPoint(event.clientX, event.clientY)
  const destination = hit?.closest<HTMLElement>('[data-task-destination]')?.dataset.taskDestination
  if (destination) {
    const folder = [...categories.value, ...lists.value].find(item => item.id === destination)
    if (folder) await moveToFolder(source, folder)
    return
  }
  const row = hit?.closest<HTMLElement>('[data-task-id]')
  const date = hit?.closest<HTMLElement>('[data-plan-date]')?.dataset.planDate
  if (date && source.planned_date !== date) {
    await postpone(source, date)
  } else if (row) {
    const target = active.value.find(task => task.id === row.dataset.taskId)
    const bounds = row.getBoundingClientRect()
    if (target) await reorder(source, target, event.clientY < bounds.top + bounds.height / 2)
  }
}
function shiftCalendar(delta: number) {
  if (calendarMode.value !== 'month') calendarDay.value = addDays(calendarDay.value, delta * (calendarMode.value === 'week' ? 7 : 1))
  else {
    const date = new Date(calendarDay.value.slice(0, 7) + '-01')
    date.setUTCMonth(date.getUTCMonth() + delta)
    calendarDay.value = date.toISOString().slice(0, 10)
  }
}
function createOnCalendar(date: string) {
  const title = window.prompt('Название задачи')
  if (title) void create(title, undefined, date)
}
function toggleFolder(id: string) {
  if (!collapsed.value.delete(id)) collapsed.value.add(id)
  localStorage.setItem('mark-folders', JSON.stringify([...collapsed.value]))
}
function toggleTree(id: string) { if (!openTrees.value.delete(id)) openTrees.value.add(id) }
function editGroup(collection: 'categories' | 'lists', item?: Folder, category_id?: string) {
  groupEditor.value = item ? { ...item, collection }
    : { collection, category_id, name: '', icon: 'Folder', color: '#81818a' }
}
async function saveGroup() {
  if (!groupEditor.value) return
  const { collection, id, name, icon, color, category_id } = groupEditor.value
  if (!name.trim()) return
  const patch = { name: name.trim(), icon, color, ...(collection === 'lists' ? { category_id } : {}) }
  if (await safely(() => workspace.mutate('/' + collection + (id ? '/' + id : ''), id ? 'PATCH' : 'POST', patch))) groupEditor.value = undefined
}
function folderPath(item: Folder) { return `/${item.category_id ? 'lists' : 'categories'}/${item.id}` }
async function folderAction(item: Folder, action: 'archive' | 'unarchive' | 'restore' | 'purge') {
  if (action === 'purge' && !window.confirm('Удалить без возможности восстановления?')) return
  await safely(() => action === 'archive' || action === 'unarchive'
    ? workspace.mutate(folderPath(item), 'PATCH', { archived_at: action === 'archive' ? new Date().toISOString() : null })
    : workspace.mutate(folderPath(item) + '/' + action, 'POST'))
  if (action === 'archive' && group.value?.id === item.id) navigate('archive')
}
async function removeGroup() {
  const value = deleteGroup.value
  if (!value) return
  const query = new URLSearchParams({ strategy: value.strategy })
  if (value.target) query.set('target', value.target)
  if (await safely(() => workspace.mutate(folderPath(value.item) + '?' + query, 'DELETE'))) {
    if (group.value?.id === value.item.id) navigate('inbox')
    deleteGroup.value = undefined
  }
}
async function dropFolder(target: Folder, event: DragEvent) {
  event.preventDefault()
  if (dragged.value) {
    const task = dragged.value
    dragged.value = undefined
    await moveToFolder(task, target)
    return
  }
  const source = draggedFolder.value
  draggedFolder.value = undefined
  if (!source || source.id === target.id || source.category_id !== target.category_id) return
  const items = (source.category_id ? lists.value.filter(item => item.category_id === source.category_id) : categories.value).filter(item => item.id !== source.id)
  const targetIndex = items.findIndex(item => item.id === target.id)
  const rect = event.currentTarget instanceof HTMLElement ? event.currentTarget.getBoundingClientRect() : undefined
  const index = targetIndex + (rect && event.clientY > rect.top + rect.height / 2 ? 1 : 0)
  const a = items[index - 1]?.position
  const b = items[index]?.position
  const position = b === undefined ? (a ?? 0) + 1024 : a === undefined ? b - 1024 : (a + b) / 2
  await safely(() => workspace.mutate(folderPath(source), 'PATCH', { position }))
}

async function moveToFolder(task: Task, folder: Folder) {
  const listId = folder.category_id ? folder.id : null
  const categoryId = folder.category_id ?? folder.id
  if (task.parent_id || task.list_id !== listId || task.category_id !== categoryId) {
    await update(task, { parent_id: null, list_id: listId, category_id: categoryId })
  }
}

watch(section, key => {
  selecting.value = false
  checked.value.clear()
  filterOpen.value = false
  const saved = JSON.parse(localStorage.getItem('mark-view-' + key) || '{}')
  sort.value = saved.sort || 'position'
  filters.value = { status: '', priority: '', category: '', list: '', planned: '', deadline: '', reminders: false, children: false, recurring: false, ...saved.filters }
}, { immediate: true })
watch([filters, sort], () => localStorage.setItem('mark-view-' + section.value, JSON.stringify({ sort: sort.value, filters: filters.value })), { deep: true })
watch(() => workspace.state.settings.theme, theme => {
  document.documentElement.dataset.theme = String(theme ?? 'system')
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    const dark = theme === 'dark' || (theme !== 'light' && meta.media === '(prefers-color-scheme: dark)')
    meta.content = dark ? '#1c1c1e' : '#fafafa'
  }
}, { immediate: true })
function sync() { now.value = new Date(); if (!workspace.busy && !document.hidden && workspace.status !== 'locked') void workspace.refresh() }
function network() { void workspace.refresh(true) }
function workerMessage(event: MessageEvent) { if (event.data?.type === 'mark-it-sync') void workspace.refresh() }
function keyboard(event: KeyboardEvent) {
  if (event.key === 'Escape') { if (menu.value) menu.value = undefined; else if (drawer.value) drawer.value = false; else if (selected.value) openTask(); return }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault(); drawer.value = true; void nextTick(() => searchField.value?.focus())
  } else if (event.key === 'n' && !event.ctrlKey && !event.metaKey && !(event.target instanceof HTMLElement && ['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target.tagName))) {
    event.preventDefault(); quickInput.value?.focus()
  }
}
onMounted(() => {
  void workspace.refresh()
  refreshTimer = window.setInterval(sync, 20000)
  navigator.serviceWorker?.addEventListener('message', workerMessage)
  window.addEventListener('online', network)
  window.addEventListener('offline', network)
  window.addEventListener('resize', placeMenu)
  window.visualViewport?.addEventListener('resize', placeMenu)
  window.visualViewport?.addEventListener('scroll', placeMenu)
  document.addEventListener('visibilitychange', sync)
  document.addEventListener('keydown', keyboard)
})
onUnmounted(() => {
  clearInterval(refreshTimer); clearTimeout(toastTimer)
  navigator.serviceWorker?.removeEventListener('message', workerMessage)
  window.removeEventListener('online', network); window.removeEventListener('offline', network)
  window.removeEventListener('resize', placeMenu)
  window.visualViewport?.removeEventListener('resize', placeMenu)
  window.visualViewport?.removeEventListener('scroll', placeMenu)
  document.removeEventListener('visibilitychange', sync); document.removeEventListener('keydown', keyboard)
})
</script>

<template>
  <div v-if="workspace.status !== 'ready'" class="login-view">
    <section v-if="workspace.status === 'locked'" class="login-card">
      <div class="brand"><img src="/mark.svg" alt=""><span>Mark it</span></div>
      <h1>Вход</h1>
      <form @submit.prevent="authenticate">
        <label>Логин<input v-model="login.username" autocomplete="username" required autofocus></label>
        <label>Пароль<input v-model="login.password" autocomplete="current-password" type="password" required></label>
        <p v-if="loginError" class="late" role="alert">{{ loginError }}</p>
        <button class="primary full" type="submit">Войти</button>
      </form>
    </section>
    <section v-else class="login-card" aria-live="polite">
      <div class="brand"><img src="/mark.svg" alt=""><span>Mark it</span></div>
      <p>{{ workspace.status === 'loading' ? 'Загружаем задачи…' : 'Не удалось подключиться к серверу' }}</p>
      <button v-if="workspace.status === 'error'" type="button" class="outline" @click="workspace.refresh()">Попробовать ещё раз</button>
    </section>
  </div>
  <div v-else class="workspace" :class="{ 'with-editor': selected }" @click.self="menu = undefined">
    <button v-if="drawer" class="scrim" type="button" aria-label="Закрыть навигацию" @click="drawer = false"></button>
    <aside class="sidebar" :class="{ 'drawer-open': drawer }" aria-label="Навигация">
      <div class="sidebar-heading">
        <button type="button" class="brand" aria-label="Mark it — Сегодня" @click="navigate('today')"><img src="/mark.svg" alt=""><span>Mark it</span></button>
        <button class="icon-button close-nav" title="Закрыть навигацию" aria-label="Закрыть навигацию" @click="drawer = false"><X /></button>
      </div>
      <label class="search-box"><Search /><input ref="searchField" v-model="search" placeholder="Поиск задач" aria-label="Поиск задач" @keydown.enter="navigate('all')"><kbd>Ctrl K</kbd></label>
      <div v-if="search.trim()" class="search-results">
        <button type="button" class="nav-item" @click="navigate('all')"><Search /> Поиск по всем задачам</button>
        <button v-for="item in searchFolders" :key="item.id" type="button" class="nav-item" @click="navigate((item.category_id ? 'list-' : 'category-') + item.id)"><component :is="folderIcon(item.icon)" /> {{ item.name }}</button>
      </div>
      <nav aria-label="Задачи" class="nav-group">
        <button v-for="item in nav" :key="item.key" type="button" class="nav-item" :class="{ 'nav-active': section === item.key }" :aria-current="section === item.key ? 'page' : undefined" @click="navigate(item.key)">
          <component :is="item.icon" /><span>{{ item.label }}</span><span v-if="item.key === 'today' && activeToday.length" class="nav-count">{{ activeToday.length }}</span>
        </button>
      </nav>
      <section class="folders">
        <header><h2>Категории</h2><button type="button" class="icon-button" title="Новая категория" aria-label="Новая категория" :disabled="workspace.offline" @click="editGroup('categories')"><Plus /></button></header>
        <div v-for="category in categories" :key="category.id">
          <div class="folder-row" :data-task-destination="category.id" :draggable="!workspace.offline" @dragstart="draggedFolder = category; $event.dataTransfer?.setData('text/plain', category.id)" @dragend="draggedFolder = undefined" @dragover.prevent @drop.stop="dropFolder(category, $event)">
            <button type="button" class="icon-button folder-toggle" :aria-expanded="!collapsed.has(category.id)" :aria-label="collapsed.has(category.id) ? 'Развернуть категорию' : 'Свернуть категорию'" @click="toggleFolder(category.id)">
              <ChevronRight v-if="collapsed.has(category.id)" /><ChevronDown v-else />
            </button>
            <button type="button" class="nav-item" :class="{ 'nav-active': section === 'category-' + category.id }" @click="navigate('category-' + category.id)">
              <component :is="folderIcon(category.icon)" :style="{ color: category.color }" /><span>{{ category.name }}</span><span class="nav-count">{{ folderCount(category) }}</span>
            </button>
          </div>
          <template v-if="!collapsed.has(category.id)">
            <div v-for="list in lists.filter(item => item.category_id === category.id)" :key="list.id" class="folder-row subfolder" :data-task-destination="list.id" :draggable="!workspace.offline"
              @dragstart="draggedFolder = list; $event.dataTransfer?.setData('text/plain', list.id)" @dragend="draggedFolder = undefined" @dragover.prevent @drop.stop="dropFolder(list, $event)">
              <button type="button" class="nav-item" :class="{ 'nav-active': section === 'list-' + list.id }" @click="navigate('list-' + list.id)">
                <component :is="folderIcon(list.icon)" :style="{ color: list.color }" /><span>{{ list.name }}</span><span class="nav-count">{{ folderCount(list) }}</span>
              </button>
            </div>
          </template>
        </div>
        <button v-if="!categories.length" class="text-button no-folders" type="button" :disabled="workspace.offline" @click="editGroup('categories')"><FolderPlus /> Добавить категорию</button>
      </section>
      <nav aria-label="История и настройки" class="nav-group nav-tools">
        <button v-for="item in tools" :key="item.key" type="button" class="nav-item" :class="{ 'nav-active': section === item.key }" :aria-current="section === item.key ? 'page' : undefined" @click="navigate(item.key)">
          <component :is="item.icon" /><span>{{ item.label }}</span><span v-if="item.key === 'notifications' && unread" class="nav-count">{{ unread }}</span>
        </button>
      </nav>
    </aside>

    <main class="main" @click="menu = undefined">
      <header class="topbar">
        <button type="button" class="icon-button mobile-menu" aria-label="Открыть меню" title="Открыть меню" @click.stop="drawer = true"><Menu /></button>
        <button type="button" class="icon-button" title="Уведомления" aria-label="Уведомления" @click="navigate('notifications')"><Bell /><span v-if="unread" class="unread-dot"></span></button>
      </header>
      <SyncStatus />
      <form v-if="workspace.authRequired" class="offline sync-login" @submit.prevent="authenticate">
        <span>Войдите, чтобы возобновить синхронизацию.</span>
        <input v-model="login.username" aria-label="Логин" placeholder="Логин" autocomplete="username" required>
        <input v-model="login.password" aria-label="Пароль" placeholder="Пароль" autocomplete="current-password" type="password" required>
        <button class="outline" type="submit">Войти</button>
        <span v-if="loginError" class="late" role="alert">{{ loginError }}</span>
      </form>
      <div class="content">
        <header class="page-header">
          <div>
            <h1>{{ label }}</h1>
            <p v-if="subtitle" class="date-line">{{ subtitle }}</p>
          </div>
          <div v-if="listSection && section !== 'trash'" class="toolbar page-actions">
            <button v-if="group && !group.category_id" type="button" class="outline" :disabled="workspace.offline" @click="editGroup('lists', undefined, group.id)"><Plus /> Список</button>
            <button v-if="group" type="button" class="icon-button outline" aria-label="Редактировать категорию или список" title="Редактировать" :disabled="workspace.offline" @click="editGroup(group.category_id ? 'lists' : 'categories', group)"><Settings /></button>
            <button type="button" class="icon-button outline" title="Фильтры и сортировка" aria-label="Фильтры и сортировка" :aria-expanded="filterOpen" @click="filterOpen = !filterOpen"><SlidersHorizontal /></button>
          </div>
        </header>

        <div v-if="search.trim() && listSection" class="search-active">Поиск: {{ search }} <button class="icon-button" type="button" title="Очистить поиск" aria-label="Очистить поиск" @click="search = ''"><X /></button></div>
        <form v-if="canCreate" class="quick-add" @submit.prevent="create()">
          <Plus /><input ref="quickInput" v-model="quick" placeholder="Добавить задачу" aria-label="Название новой задачи" maxlength="500" required>
          <button type="submit" class="quick-submit" aria-label="Добавить задачу" :disabled="workspace.busy || !quick.trim()"><span>Добавить</span><ArrowRight /></button>
        </form>
        <div v-if="filterOpen" class="filters">
          <label>Сортировка<select v-model="sort"><option value="position">Вручную</option><option value="planned_date">По дате</option><option value="deadline">Дедлайн</option><option value="priority">Приоритет</option><option value="title">Название</option><option value="created_at">Создание</option><option value="completed_at">Завершение</option></select></label>
          <label>Статус<select v-model="filters.status"><option value="">Любой</option><option value="active">В работе</option><option value="completed">Выполненные</option></select></label>
          <label>Приоритет<select v-model="filters.priority"><option value="">Любой</option><option value="0">Без приоритета</option><option value="1">Низкий</option><option value="2">Средний</option><option value="3">Высокий</option></select></label>
          <label>Категория<select v-model="filters.category"><option value="">Все</option><option v-for="item in categories" :key="item.id" :value="item.id">{{ item.name }}</option></select></label>
          <label>Список<select v-model="filters.list"><option value="">Все</option><option v-for="item in lists" :key="item.id" :value="item.id">{{ item.name }}</option></select></label>
          <label>Дата<input v-model="filters.planned" type="date"></label>
          <label>Дедлайн<input v-model="filters.deadline" type="date"></label>
          <label class="inline-control"><input v-model="filters.reminders" type="checkbox"> С напоминаниями</label>
          <label class="inline-control"><input v-model="filters.children" type="checkbox"> С подзадачами</label>
          <label class="inline-control"><input v-model="filters.recurring" type="checkbox"> С повторением</label>
          <button type="button" class="outline" :disabled="!workspace.localReady" @click="selecting = !selecting; checked.clear()">{{ selecting ? 'Снять выделение' : 'Выделить несколько' }}</button>
        </div>
        <div v-if="selecting" class="selection-bar">
          <span>Выбрано: {{ checked.size }}</span>
          <button class="text-button" type="button" :disabled="!checked.size || workspace.busy" @click="bulk('tomorrow')">На завтра</button>
          <button class="text-button" type="button" :disabled="!checked.size || workspace.busy" @click="bulk('complete')">Выполнить</button>
          <button class="text-button late" type="button" :disabled="!checked.size || workspace.busy" @click="bulk('delete')">Удалить</button>
          <button class="icon-button" type="button" aria-label="Отмена выделения" @click="selecting = false; checked.clear()"><X /></button>
        </div>

        <SettingsPane v-if="section === 'settings'" @alert="alert" @logout="logout" />
        <section v-else-if="section === 'notifications'" aria-label="Уведомления">
          <div v-if="!workspace.state.notifications.length" class="empty"><Bell /><p>Уведомлений пока нет</p></div>
          <article v-for="notice in workspace.state.notifications" :key="notice.id" class="notice" :class="{ unread: !notice.read_at }">
            <strong>{{ notice.title }}</strong><span class="muted">{{ formatDay(notice.created_at) }}</span>
            <p>{{ notice.body }}</p>
            <div class="toolbar">
              <button v-if="notice.task_id" type="button" class="text-button" @click="openTask(notice.task_id)">Открыть задачу</button>
              <button v-if="!notice.read_at" type="button" class="text-button" :disabled="workspace.offline || workspace.busy" @click="safely(() => workspace.mutate('/notifications/' + notice.id + '/read', 'POST'))">Прочитано</button>
              <button v-if="notice.task_id" type="button" class="text-button" :disabled="workspace.offline || workspace.busy" @click="safely(() => workspace.mutate('/notifications/' + notice.id + '/snooze', 'POST', { minutes: 15 }))">Через 15 мин.</button>
            </div>
          </article>
        </section>
        <section v-else-if="section === 'calendar'" aria-label="Календарь">
          <div class="calendar-toolbar">
            <div class="toolbar">
              <button class="icon-button outline" type="button" aria-label="Назад" @click="shiftCalendar(-1)"><ChevronLeft /></button>
              <button class="icon-button outline" type="button" aria-label="Вперёд" @click="shiftCalendar(1)"><ChevronRight /></button>
              <button class="outline" type="button" @click="calendarDay = today">Сегодня</button>
            </div>
            <h2>{{ formatDay(calendarDay, calendarMode === 'month' ? { year: 'numeric', month: 'long' } : { day: 'numeric', month: 'long' }) }}</h2>
            <label class="calendar-mode"><select v-model="calendarMode" aria-label="Режим календаря"><option value="day">День</option><option value="week">Неделя</option><option value="month">Месяц</option></select></label>
          </div>
          <div class="calendar" :class="'calendar-' + calendarMode">
            <template v-if="calendarMode !== 'day'">
              <div v-for="day in weekdayLabels" :key="day" class="calendar-heading">{{ day }}</div>
            </template>
            <div v-for="day in calendarDays" :key="day.key" class="calendar-cell" :data-plan-date="day.key" :class="{ 'calendar-today': day.key === today }" @dragover.prevent @drop.stop="dropDate(day.key)">
              <header>
                <button type="button" class="date-button" :title="formatDay(day.key)" @click="calendarMode = 'day'; calendarDay = day.key">{{ Number(day.key.slice(-2)) }}</button>
                <button v-if="workspace.localReady" class="icon-button calendar-add" type="button" title="Добавить задачу на дату" aria-label="Добавить задачу на дату" @click="createOnCalendar(day.key)"><Plus /></button>
              </header>
              <button v-for="task in day.items" :key="task.id" type="button" class="calendar-task" :draggable="workspace.localReady" :title="task.title" @click="openTask(task.id)" @dragstart="drag($event, task)" @dragend="dragged = undefined">{{ task.planned_time ? formatTaskTime(task.planned_time, twelveHour) : '' }} {{ task.title }}</button>
            </div>
          </div>
        </section>
        <section v-if="section === 'archive' || section === 'trash'" aria-label="Категории и списки">
          <div v-if="section === 'archive' && !archivedGroups.length" class="empty"><Archive /><p>Архив пока пуст</p></div>
          <article v-for="item in section === 'archive' ? archivedGroups : trashedGroups" :key="item.id" class="setting-row">
            <component :is="folderIcon(item.icon)" :style="{ color: item.color }" /><span>{{ item.name }}</span>
            <button class="text-button" type="button" :disabled="workspace.offline || workspace.busy" @click="folderAction(item, section === 'archive' ? 'unarchive' : 'restore')">Восстановить</button>
            <button v-if="section === 'trash'" class="text-button late" type="button" :disabled="workspace.offline || workspace.busy" @click="folderAction(item, 'purge')">Удалить навсегда</button>
          </article>
        </section>
        <template v-if="listSection">
          <template v-for="block in blocks" :key="block.key">
            <section v-if="!('fold' in block) && (rows(block.items).length || ['today', 'tomorrow', 'planning', 'week'].includes(section) && block.key !== 'overdue')"
              class="task-block" :data-plan-date="'date' in block ? block.date : undefined" :class="{ 'overdue-block': block.key === 'overdue' }" @dragover.prevent @drop="dropDate('date' in block ? block.date : undefined)">
              <h2>{{ block.name }} <span class="count">{{ block.items.filter(matches).length }}</span></h2>
              <p v-if="!rows(block.items).length" class="block-empty">{{ block.key === 'today' ? 'На сегодня задач нет' : 'Нет задач' }}</p>
              <TaskRow v-for="{ task, depth } in rows(block.items)" :key="task.id" :task="task" :today="today" :depth="depth" :numeric-dates="numericDates" :twelve-hour="twelveHour" :section-date="'date' in block ? block.date : undefined"
                :selected="selected?.id === task.id" :checked="checked.has(task.id)" :selecting="selecting"
                :dragging="dragged?.id === task.id" :draggable="workspace.localReady && sort === 'position' && !task.deleted_at && !task.completed_at"
                :open="openTrees.has(task.id)" :folder="folderName(task)"
                :progress="children.get(task.id)?.length ? children.get(task.id)!.filter(item => item.completed_at).length + '/' + children.get(task.id)!.length : undefined"
                @open="openTask(task.id)" @complete="complete(task)" @toggle="toggleTree(task.id)" @select="markChecked(task.id)"
                @context="openMenu(task, $event)" @drag="drag($event, task)" @dragend="dragged = undefined" @drop="drop($event, task, 'date' in block ? block.date : undefined)"
                @touch-start="dragged = task" @touch-drop="touchDrop" />
            </section>
            <details v-else-if="'fold' in block && completionDisplay !== 'hidden'" :open="completionDisplay === 'expanded'" class="completed-block">
              <summary><Check /> {{ block.name }} <span class="count">{{ block.items.filter(matches).length }}</span></summary>
              <TaskRow v-for="{ task, depth } in rows(block.items)" :key="task.id" :task="task" :today="today" :depth="depth" :numeric-dates="numericDates" :twelve-hour="twelveHour"
                :selected="selected?.id === task.id" :checked="false" :selecting="false" :dragging="false" :draggable="false"
                :open="openTrees.has(task.id)" :folder="folderName(task)" @open="openTask(task.id)" @complete="complete(task)" @toggle="toggleTree(task.id)" @context="openMenu(task, $event)" />
            </details>
          </template>
          <div v-if="!['today', 'tomorrow', 'planning', 'week'].includes(section) && blocks.every(block => !rows(block.items).length) && (section !== 'trash' || !trashedGroups.length)" class="empty">
            <ClipboardList /><p>{{ search.trim() ? 'Задачи не найдены' : section === 'trash' ? 'Корзина пуста' : 'Задач пока нет' }}</p>
            <button v-if="canCreate" type="button" class="text-button" @click="quickInput?.focus()"><Plus /> Добавить задачу</button>
          </div>
        </template>
      </div>
    </main>

    <TaskEditor v-if="selected" :key="selected.id + ':' + editorRevision" :task="selected" :tasks="workspace.state.tasks" :categories="categories" :lists="lists" :today="today"
      :read-only="!workspace.localReady" :busy="false" :hide-completed-children="workspace.state.settings.show_completed_children === false" @close="openTask()" @save="saveTask"
      @complete="complete(selected)" @remove="taskAction(selected, 'delete')" @child="create($event, selected)" @open="openTask" />
    <nav v-if="!selected" class="mobile-nav" aria-label="Быстрая навигация">
      <button v-for="item in [nav[0], nav[1], nav[4], nav[6]]" :key="item.key" type="button" :class="{ 'mobile-active': section === item.key }" @click="navigate(item.key)"><component :is="item.icon" />{{ item.key === 'planning' ? 'Планирование' : item.label }}</button>
    </nav>
    <div v-if="menu" class="menu-shield" @click="menu = undefined"></div>
    <section v-if="menu" ref="menuPanel" class="context-menu" aria-label="Действия с задачей">
      <template v-if="menu.task.deleted_at">
        <button type="button" @click="taskAction(menu.task, 'restore')">Восстановить</button>
        <button class="late" type="button" @click="taskAction(menu.task, 'purge')">Удалить навсегда</button>
      </template>
      <template v-else>
        <button class="late" type="button" @click="taskAction(menu.task, 'delete')"><Trash2 /> В корзину</button>
        <button type="button" @click="taskAction(menu.task, 'duplicate')">Дублировать</button>
        <template v-if="!menu.task.completed_at && !menu.task.skipped_at">
          <hr>
          <h3>Запланировать</h3>
          <button v-for="[text, date] in quickDates" :key="text" type="button" @click="postpone(menu.task, date)">{{ text }}</button>
          <button type="button" @click="contextDate = !contextDate">Выбрать дату</button>
          <form v-if="contextDate" class="inline-form" @submit.prevent="postpone(menu.task, customDate)">
            <input v-model="customDate" type="date" aria-label="Запланировать на дату" required><button type="submit" class="icon-button" aria-label="Применить дату"><Check /></button>
          </form>
          <hr>
          <button type="button" @click="(() => {
            const task = menu.task; const items = active.filter(item => item.parent_id === task.parent_id && item.id !== task.id).sort(compare);
            const previous = items.reverse().find(item => compare(item, task) <= 0); if (previous) reorder(task, previous, true); menu = undefined
          })()"><ArrowUp /> Переместить выше</button>
          <button type="button" @click="(() => {
            const task = menu.task; const following = active.filter(item => item.parent_id === task.parent_id && item.id !== task.id).sort(compare).find(item => compare(item, task) > 0);
            if (following) reorder(task, following, false); menu = undefined
          })()"><ArrowDown /> Переместить ниже</button>
          <button v-if="menu.task.recurrence?.frequency || menu.task.series_id" type="button" @click="taskAction(menu.task, 'skip')">Пропустить повторение</button>
          <button v-if="menu.task.series_id && !menu.task.paused_at" type="button" @click="taskAction(menu.task, 'pause')">Приостановить серию</button>
          <button v-if="menu.task.series_id && menu.task.paused_at" type="button" @click="taskAction(menu.task, 'resume')">Возобновить серию</button>
        </template>
      </template>
    </section>
    <div v-if="groupEditor" class="modal-shield" @click.self="groupEditor = undefined">
      <section class="modal" role="dialog" aria-modal="true" aria-label="Редактор категории или списка">
        <header><h2>{{ groupEditor.id ? 'Редактирование' : groupEditor.collection === 'categories' ? 'Новая категория' : 'Новый список' }}</h2><button type="button" class="icon-button" aria-label="Закрыть" @click="groupEditor = undefined"><X /></button></header>
        <form @submit.prevent="saveGroup">
          <label>Название<input v-model="groupEditor.name" maxlength="120" required autofocus></label>
          <label v-if="groupEditor.collection === 'lists'">Категория<select v-model="groupEditor.category_id" required><option v-for="item in categories" :key="item.id" :value="item.id">{{ item.name }}</option></select></label>
          <IconPicker v-model:icon="groupEditor.icon" v-model:color="groupEditor.color" />
          <div class="toolbar modal-actions">
            <button type="submit" class="primary" :disabled="workspace.busy">Сохранить</button>
            <button v-if="groupEditor.id && group" type="button" class="outline" @click="folderAction(group, 'archive'); groupEditor = undefined">В архив</button>
            <button v-if="groupEditor.id && group" type="button" class="text-button late" @click="deleteGroup = { item: group, collection: groupEditor.collection, strategy: 'trash', target: '' }; groupEditor = undefined">Удалить</button>
          </div>
        </form>
      </section>
    </div>
    <div v-if="deleteGroup" class="modal-shield" @click.self="deleteGroup = undefined">
      <section class="modal" role="dialog" aria-modal="true" aria-label="Удаление категории или списка">
        <header><h2>Удалить «{{ deleteGroup.item.name }}»</h2><button type="button" class="icon-button" aria-label="Закрыть" @click="deleteGroup = undefined"><X /></button></header>
        <form @submit.prevent="removeGroup">
          <label>Что сделать с содержимым<select v-model="deleteGroup.strategy"><option value="trash">Переместить в корзину</option><option value="inbox">Переместить задачи во Входящие</option><option v-if="deleteGroup.collection === 'categories'" value="move">Переместить в другую категорию</option></select></label>
          <p v-if="deleteGroup.strategy === 'inbox'" class="muted">Задачи потеряют привязку к спискам, списки переместятся в корзину.</p>
          <label v-if="deleteGroup.strategy === 'move'">Целевая категория<select v-model="deleteGroup.target" required><option value="" disabled>Выберите категорию</option><option v-for="item in categories.filter(item => item.id !== deleteGroup?.item.id)" :key="item.id" :value="item.id">{{ item.name }}</option></select></label>
          <button type="submit" class="danger" :disabled="workspace.busy">Удалить</button>
        </form>
      </section>
    </div>
    <div v-if="toast" class="toast" role="status"><span>{{ toast }}</span><button v-if="undo" type="button" @click="safely(undo); toast = ''">Отменить</button><button type="button" class="icon-button" aria-label="Закрыть сообщение" @click="toast = ''"><X /></button></div>
  </div>
</template>
