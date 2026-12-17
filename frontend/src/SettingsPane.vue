<script setup lang="ts">
import { computed, ref } from 'vue'
import { request } from './api'
import { useWorkspace } from './store'

const workspace = useWorkspace()
const emit = defineEmits<{ alert: [text: string]; logout: [] }>()
const settings = ref({
  theme: 'system', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  start_view: 'today', first_weekday: 1,
  date_format: 'short', time_format: '24h',
  completed_today: 'collapsed', show_completed_children: true,
  ...workspace.state.settings,
})
if (settings.value.start_view === 'planning') settings.value.start_view = 'today'
const timeZoneOptions = computed(() => Array.from(new Set([
  'UTC', 'Europe/Moscow', 'Asia/Irkutsk', Intl.DateTimeFormat().resolvedOptions().timeZone,
  ...((Intl as unknown as { supportedValuesOf?: (kind: string) => string[] }).supportedValuesOf?.('timeZone') ?? []),
])).sort())
const oldPassword = ref('')
const newPassword = ref('')
const importState = ref<unknown>()
const importPreview = ref<unknown>()
const busy = ref(false)

async function action(run: () => Promise<void>, message?: string) {
  if (busy.value || workspace.offline) return
  busy.value = true
  try {
    await run()
    if (message) emit('alert', message)
  } catch (error) { emit('alert', error instanceof Error ? error.message : 'Ошибка операции') }
  finally { busy.value = false }
}
async function readFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  importState.value = undefined
  importPreview.value = undefined
  await action(async () => {
    const data = JSON.parse(await file.text())
    importPreview.value = await request('/import/preview', 'POST', data)
    importState.value = data
  })
  input.value = ''
}
function restore() {
  if (!importState.value || !window.confirm('Заменить текущие задачи, категории и списки данными из этой резервной копии?')) return
  void action(async () => {
    await workspace.mutate('/import/restore', 'POST', importState.value)
    importState.value = undefined
    importPreview.value = undefined
  }, 'Резервная копия восстановлена')
}
</script>

<template>
  <div class="settings-pane">
    <form class="settings-section" @submit.prevent="action(async () => { await workspace.mutate('/settings', 'PATCH', settings) }, 'Настройки сохранены')">
      <h2>Интерфейс и время</h2>
      <fieldset :disabled="workspace.offline || busy">
        <label>Тема<select v-model="settings.theme"><option value="system">Как в системе</option><option value="light">Светлая</option><option value="dark">Тёмная</option></select></label>
        <label>Часовой пояс<select v-model="settings.timezone"><option v-for="timezone in timeZoneOptions" :key="timezone" :value="timezone">{{ timezone }}</option></select></label>
        <div class="form-grid">
          <label>Стартовый раздел<select v-model="settings.start_view"><option value="today">Сегодня</option><option value="tomorrow">Завтра</option><option value="inbox">Входящие</option><option value="all">Все задачи</option></select></label>
          <label>Первый день недели<select v-model.number="settings.first_weekday"><option :value="1">Понедельник</option><option :value="0">Воскресенье</option><option :value="6">Суббота</option></select></label>
          <label>Формат даты<select v-model="settings.date_format"><option value="short">28 нояб.</option><option value="numeric">28.11.2026</option></select></label>
          <label>Формат времени<select v-model="settings.time_format"><option value="24h">18:30</option><option value="12h">6:30 PM</option></select></label>
          <label>Выполненные сегодня<select v-model="settings.completed_today"><option value="collapsed">Свернуть</option><option value="expanded">Развернуть</option><option value="hidden">Скрыть</option></select></label>
          <label class="inline-control"><input v-model="settings.show_completed_children" type="checkbox"> Показывать выполненные подзадачи</label>
        </div>
      </fieldset>
      <button class="primary" type="submit" :disabled="workspace.offline || busy">Сохранить настройки</button>
    </form>
    <section class="settings-section">
      <h2>Данные</h2>
      <div class="toolbar">
        <a class="outline" href="/api/export/json" download>Экспорт JSON</a><a class="outline" href="/api/export/csv" download>Экспорт CSV</a>
      </div>
      <label>Проверить резервную копию JSON<input type="file" accept="application/json,.json" :disabled="busy || workspace.offline" @change="readFile"></label>
      <template v-if="importState">
        <pre>{{ JSON.stringify(importPreview, null, 2) }}</pre>
        <p class="late">При восстановлении данные из копии заменят текущие задачи, категории и списки. Перед продолжением скачайте текущую копию JSON.</p>
        <button class="danger" type="button" :disabled="busy || workspace.offline" @click="restore">Восстановить из копии</button>
      </template>
    </section>
    <form class="settings-section" @submit.prevent="action(async () => {
      await request('/auth/password', 'POST', { old_password: oldPassword, new_password: newPassword }); oldPassword = ''; newPassword = ''
    }, 'Пароль изменён')">
      <h2>Безопасность</h2>
      <div class="form-grid">
        <label>Текущий пароль<input v-model="oldPassword" type="password" autocomplete="current-password" required></label>
        <label>Новый пароль<input v-model="newPassword" type="password" autocomplete="new-password" minlength="12" required></label>
      </div>
      <div class="toolbar">
        <button class="outline" type="submit" :disabled="busy || workspace.offline">Сменить пароль</button>
        <button class="outline" type="button" :disabled="busy || workspace.offline" @click="action(async () => { await request('/auth/revoke', 'POST') }, 'Другие сессии завершены')">Завершить другие сессии</button>
        <button class="text-button late" type="button" :disabled="busy || workspace.offline" @click="emit('logout')">Выйти</button>
      </div>
    </form>
  </div>
</template>
