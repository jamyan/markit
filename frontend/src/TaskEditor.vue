<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Bell, CalendarDays, Check, CirclePlus, Eye, Flag, Repeat2, Trash2, X } from 'lucide-vue-next'
import MarkdownIt from 'markdown-it'
import { addDays, nextMonday } from './dates'
import type { Folder, Task, TaskPatch } from './types'

const props = defineProps<{ task: Task; tasks: Task[]; categories: Folder[]; lists: Folder[]; today: string; readOnly: boolean; busy: boolean; hideCompletedChildren?: boolean }>()
const emit = defineEmits<{ close: []; save: [patch: TaskPatch, scope: string | undefined, base: Task]; complete: []; remove: []; child: [title: string]; open: [id: string] }>()
const draft = ref<Task>(structuredClone(JSON.parse(JSON.stringify(props.task))))
const location = ref('')
let editorBase: Task
let initialPatch: TaskPatch
const seriesScope = ref('current')
const childTitle = ref('')
const preview = ref(false)
const customDates = ref('')
const markdown = new MarkdownIt({ html: false, linkify: true }).disable(['image'])
const previewHtml = computed(() => markdown.render(draft.value.description ?? ''))
const children = computed(() => props.tasks.filter(task => task.parent_id === props.task.id && !task.deleted_at))
const possibleParents = computed(() => {
  const byId = new Map(props.tasks.map(task => [task.id, task]))
  return props.tasks.filter(task => {
    let cursor: Task | undefined = task
    const seen = new Set<string>()
    while (cursor && !seen.has(cursor.id)) {
      if (cursor.id === props.task.id || cursor.deleted_at) return false
      seen.add(cursor.id)
      cursor = cursor.parent_id ? byId.get(cursor.parent_id) : undefined
    }
    return true
  })
})
const locked = computed(() => props.readOnly || Boolean(props.task.deleted_at))
const quickDates = computed(() => [
  ['Сегодня', props.today], ['Завтра', addDays(props.today, 1)], ['Послезавтра', addDays(props.today, 2)],
  ['Через неделю', addDays(props.today, 7)], ['Следующий понедельник', nextMonday(props.today)], ['Без даты', ''],
])

watch(() => props.task.id, () => {
  editorBase = structuredClone(JSON.parse(JSON.stringify(props.task))) as Task
  const task = structuredClone(editorBase)
  task.recurrence = { frequency: '', interval: 1, mode: 'schedule', ...task.recurrence }
  task.reminders = (task.reminders ?? []).map(item => ({ ...item, at: item.at?.slice(0, 16) }))
  task.deadline = task.deadline?.slice(0, 10) ?? null
  task.planned_time = task.planned_time?.slice(0, 5) ?? null
  draft.value = task
  location.value = task.list_id ? `l:${task.list_id}` : task.category_id ? `c:${task.category_id}` : ''
  childTitle.value = ''
  seriesScope.value = 'current'
  customDates.value = task.recurrence.dates?.join(', ') ?? ''
  preview.value = Boolean(task.deleted_at || props.readOnly)
  initialPatch = structuredClone(JSON.parse(JSON.stringify(buildPatch())))
}, { immediate: true })

function toggleWeekday(day: number) {
  const rule = draft.value.recurrence
  if (!rule) return
  const days = rule.weekdays ?? []
  rule.weekdays = days.includes(day) ? days.filter(item => item !== day)
    : rule.frequency === 'monthly' ? [day] : [...days, day]
}
function buildPatch(): TaskPatch {
  const task = draft.value
  const [kind, id] = location.value.split(':')
  const input = task.recurrence
  const rule = input?.frequency ? {
    frequency: input.frequency,
    interval: input.frequency === 'custom' ? 1 : input.interval || 1,
    mode: input.frequency === 'custom' ? 'schedule' as const : input.mode || 'schedule' as const,
    ...(input.count ? { count: input.count } : {}),
    ...(input.until ? { until: input.until } : {}),
    ...(input.frequency === 'weekly' && input.weekdays?.length ? { weekdays: input.weekdays } : {}),
    ...(input.frequency === 'monthly' && input.ordinal ? { ordinal: input.ordinal, weekdays: input.weekdays } : {}),
    ...(input.frequency === 'monthly' && !input.ordinal && input.month_day ? { month_day: input.month_day } : {}),
    ...(input.frequency === 'custom' ? { dates: customDates.value.split(/[\s,;]+/).filter(Boolean) } : {}),
  } : null
  return {
    title: task.title.trim(), description: task.description, planned_date: task.planned_date || null,
    planned_time: task.planned_time || null, deadline: task.deadline || null, priority: task.priority,
    parent_id: task.parent_id || null,
    category_id: kind === 'c' ? id : kind === 'l' ? props.lists.find(item => item.id === id)?.category_id ?? null : null,
    list_id: kind === 'l' ? id : null, recurrence: rule, reminders: task.reminders,
  }
}
function save() {
  if (!draft.value.title.trim()) return
  const patch = buildPatch()
  const changes = Object.fromEntries(Object.entries(patch).filter(([key, value]) =>
    JSON.stringify(value) !== JSON.stringify(initialPatch[key as keyof TaskPatch]))) as TaskPatch
  emit('save', changes, props.task.series_id ? seriesScope.value : undefined, editorBase)
}
function addChild() {
  if (!childTitle.value.trim()) return
  emit('child', childTitle.value.trim())
  childTitle.value = ''
}
</script>

<template>
  <aside class="editor" aria-label="Редактор задачи">
    <header class="editor-header">
      <span>Задача</span>
      <div class="toolbar">
        <button v-if="!locked" type="button" class="icon-button" :title="task.completed_at || task.skipped_at ? 'Вернуть в работу' : 'Выполнить'" :aria-label="task.completed_at || task.skipped_at ? 'Вернуть в работу' : 'Выполнить'" @click="emit('complete')"><Check /></button>
        <button v-if="!locked" type="button" class="icon-button" title="Удалить" aria-label="Удалить задачу" @click="emit('remove')"><Trash2 /></button>
        <button type="button" class="icon-button" title="Закрыть" aria-label="Закрыть задачу" @click="emit('close')"><X /></button>
      </div>
    </header>
    <form class="editor-body" @submit.prevent="save">
      <fieldset :disabled="locked || busy">
        <label>Название<input v-model="draft.title" class="title-input" maxlength="500" required></label>
        <div class="label-row"><span>Описание Markdown</span><button v-if="!locked" class="text-button" type="button" :aria-pressed="preview" @click="preview = !preview"><Eye /> {{ preview ? 'Редактировать' : 'Предпросмотр' }}</button></div>
        <div v-if="preview" class="markdown-preview" v-html="previewHtml"></div>
        <textarea v-else v-model="draft.description" rows="4" placeholder="Добавить описание" aria-label="Описание Markdown"></textarea>
        <div class="property-heading"><CalendarDays /> Планирование</div>
        <div class="form-grid">
          <label>Дата<input v-model="draft.planned_date" type="date"></label>
          <label>Время<input v-model="draft.planned_time" type="time"></label>
        </div>
        <div class="quick-dates">
          <button v-for="[label, value] in quickDates" :key="label" type="button" class="chip" :aria-pressed="draft.planned_date === value" @click="draft.planned_date = value">{{ label }}</button>
        </div>
        <label>Дедлайн<input v-model="draft.deadline" type="date"></label>
        <label><span><Flag /> Приоритет</span>
          <select v-model.number="draft.priority"><option :value="0">Без приоритета</option><option :value="1">Низкий</option><option :value="2">Средний</option><option :value="3">Высокий</option></select>
        </label>
        <label>Категория или список
          <select v-model="location" :disabled="Boolean(draft.parent_id)">
            <option value="">Входящие</option>
            <optgroup v-for="category in categories" :key="category.id" :label="category.name">
              <option :value="`c:${category.id}`">{{ category.name }}</option>
              <option v-for="list in lists.filter(item => item.category_id === category.id)" :key="list.id" :value="`l:${list.id}`">{{ list.name }}</option>
            </optgroup>
          </select>
        </label>
        <label>Родительская задача
          <select v-model="draft.parent_id"><option value="">Самостоятельная задача</option><option v-for="item in possibleParents" :key="item.id" :value="item.id">{{ item.title }}</option></select>
        </label>
        <details v-if="draft.recurrence" :open="Boolean(draft.recurrence.frequency)">
          <summary><Repeat2 /> Повторение</summary>
          <label>Периодичность
            <select v-model="draft.recurrence.frequency">
              <option value="">Без повторения</option><option value="daily">Ежедневно</option><option value="weekdays">В рабочие дни</option>
              <option value="weekends">В выходные</option><option value="weekly">Еженедельно</option><option value="monthly">Ежемесячно</option>
              <option value="yearly">Ежегодно</option><option value="custom">Произвольные даты</option>
            </select>
          </label>
          <template v-if="draft.recurrence.frequency">
            <label v-if="draft.recurrence.frequency !== 'custom'">Способ<select v-model="draft.recurrence.mode"><option value="schedule">По расписанию</option><option value="completion">После выполнения</option></select></label>
            <label v-if="draft.recurrence.frequency !== 'custom'">Интервал<input v-model.number="draft.recurrence.interval" type="number" min="1" max="999"></label>
            <label v-else>Даты через запятую<input v-model="customDates" placeholder="2026-12-05, 2026-12-10" required></label>
            <div v-if="draft.recurrence.frequency === 'monthly'" class="form-grid">
              <label>Число месяца<input v-model.number="draft.recurrence.month_day" type="number" min="-1" max="31" placeholder="-1 — последнее" :disabled="Boolean(draft.recurrence.ordinal)"></label>
              <label>Неделя месяца<select v-model.number="draft.recurrence.ordinal" @change="draft.recurrence.weekdays = []"><option value="">Любая</option><option :value="1">Первая</option><option :value="2">Вторая</option><option :value="3">Третья</option><option :value="4">Четвёртая</option><option :value="5">Пятая</option><option :value="-1">Последняя</option></select></label>
            </div>
            <div v-if="draft.recurrence.frequency === 'weekly' || draft.recurrence.frequency === 'monthly' && draft.recurrence.ordinal" class="quick-dates">
              <button v-for="(day, index) in ['Пн','Вт','Ср','Чт','Пт','Сб','Вс']" :key="day" type="button" class="chip"
                :aria-pressed="draft.recurrence.weekdays?.includes(index)" @click="toggleWeekday(index)">{{ day }}</button>
            </div>
            <div class="form-grid">
              <label>Повторять до<input v-model="draft.recurrence.until" type="date"></label>
              <label>Количество<input v-model.number="draft.recurrence.count" type="number" min="1" placeholder="Бессрочно"></label>
            </div>
            <label v-if="task.series_id">Изменить<select v-model="seriesScope"><option value="current">Только этот экземпляр</option><option value="future">Этот и следующие</option><option value="all">Всю серию</option></select></label>
          </template>
        </details>
        <details v-if="draft.reminders" :open="Boolean(draft.reminders.length)">
          <summary><Bell /> Напоминания <span v-if="draft.reminders.length" class="count">{{ draft.reminders.length }}</span></summary>
          <div v-for="(item, index) in draft.reminders" :key="index" class="reminder-form">
            <label>Когда<select v-model="item.kind"><option value="planned">До даты задачи</option><option value="deadline">До дедлайна</option><option value="absolute">В указанное время</option><option value="overdue">Каждый день просрочки</option></select></label>
            <label v-if="item.kind === 'absolute'">Дата и время<input v-model="item.at" type="datetime-local" required></label>
            <label v-if="item.kind === 'planned' || item.kind === 'deadline'">Минут до события<input v-model.number="item.minutes_before" type="number" min="0" required></label>
            <label v-if="item.kind !== 'overdue'" class="inline-control"><input v-model="item.daily" type="checkbox"> Каждый день</label>
            <button type="button" class="text-button late" @click="draft.reminders.splice(index, 1)">Удалить напоминание</button>
          </div>
          <button type="button" class="text-button" @click="draft.reminders.push({ kind: 'planned', minutes_before: 0 })"><CirclePlus /> Добавить напоминание</button>
        </details>
      </fieldset>
      <button v-if="!locked" type="submit" class="primary full" :disabled="busy || !draft.title.trim()">Сохранить</button>
    </form>
    <section class="editor-children">
      <h3>Подзадачи <span class="muted">{{ children.filter(item => item.completed_at).length }}/{{ children.length }}</span></h3>
      <button v-for="item in children.filter(child => !hideCompletedChildren || !child.completed_at)" :key="item.id" type="button" class="child-link" @click="emit('open', item.id)">
        <Check v-if="item.completed_at" /> <span :class="{ completed: item.completed_at }">{{ item.title }}</span>
      </button>
      <form v-if="!locked" class="inline-form" @submit.prevent="addChild">
        <input v-model="childTitle" aria-label="Новая подзадача" placeholder="Новая подзадача" maxlength="500" required>
        <button type="submit" class="icon-button" title="Добавить подзадачу" aria-label="Добавить подзадачу" :disabled="busy || !childTitle.trim()"><CirclePlus /></button>
      </form>
    </section>
  </aside>
</template>
