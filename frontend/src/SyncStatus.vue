<script setup lang="ts">
import { ref } from 'vue'
import { Cloud, CloudOff, RefreshCw } from 'lucide-vue-next'
import { useWorkspace } from './store'
import type { PendingOperation } from './offline'
import type { Task, TaskPatch } from './types'

const workspace = useWorkspace()
const placement = ref<Record<string, string>>({})
const choices = ref<Record<string, Record<string, string>>>({})
const message = ref('')
const labels: Record<string, string> = {
  title: 'Название', description: 'Описание', planned_date: 'Дата', planned_time: 'Время', deadline: 'Дедлайн',
  priority: 'Приоритет', position: 'Порядок', recurrence: 'Повторения', reminders: 'Напоминания',
}
const current = (id: string) => workspace.serverTasks.find(task => task.id === id)
const folders = () => workspace.state.categories.filter(item => !item.deleted_at && !item.archived_at)
const lists = (id: string) => workspace.state.lists.filter(item => item.category_id === id && !item.deleted_at && !item.archived_at)
const format = (value: unknown) => value == null || value === '' ? '—' : typeof value === 'object' ? JSON.stringify(value) : String(value)
function fields(issue: PendingOperation) {
  const remote = current(issue.task_id)
  return Object.entries(issue.data ?? {}).filter(([key, value]) => {
    const field = key as keyof Task
    return labels[key] && remote && JSON.stringify(remote[field]) !== JSON.stringify(issue.base?.[field])
      && JSON.stringify(remote[field]) !== JSON.stringify(value)
  })
}
function selectField(id: string, key: string, event: Event) {
  const fields = choices.value[id] ??= {}
  fields[key] = (event.target as HTMLSelectElement).value
}
async function resolve(issue: PendingOperation, choice: 'server' | 'local' | 'copy' | 'retry') {
  message.value = ''
  const location = placement.value[issue.id]
  let destination: TaskPatch | undefined
  if (location !== undefined && location !== '') {
    const [kind, id] = location.split(':')
    const list = kind === 'l' ? workspace.state.lists.find(item => item.id === id) : undefined
    destination = { parent_id: null, list_id: list?.id ?? null, category_id: kind === 'c' ? id : list?.category_id ?? null }
  }
  const takeServer = Object.entries(choices.value[issue.id] ?? {}).filter(([, value]) => value === 'server').map(([key]) => key)
  try { await workspace.resolveIssue(issue.id, choice, destination, takeServer) }
  catch (error) { message.value = error instanceof Error ? error.message : 'Не удалось сохранить решение' }
}
</script>

<template>
  <details class="sync-status">
    <summary>
      <CloudOff v-if="workspace.offline" /><RefreshCw v-else-if="workspace.syncing" /><Cloud v-else />
      <span role="status">
        <template v-if="workspace.localError || workspace.syncError">Ошибка синхронизации</template>
        <template v-else-if="workspace.issues.some(item => item.status === 'conflict')">Требуется разрешить конфликты</template>
        <template v-else-if="workspace.issues.length">Ошибка синхронизации</template>
        <template v-else-if="workspace.authRequired">Требуется вход</template>
        <template v-else-if="workspace.offline">Нет связи с сервером</template>
        <template v-else-if="workspace.syncing">Синхронизация выполняется</template>
        <template v-else-if="!workspace.pending">Синхронизировано</template>
        <template v-if="workspace.pending"> · Ожидают синхронизации: {{ workspace.pending }}</template>
      </span>
    </summary>
    <div class="sync-details">
      <p v-if="workspace.offline && workspace.localReady">Офлайн-режим. Изменения сохраняются на устройстве и будут синхронизированы автоматически.</p>
      <p v-if="!workspace.localReady">Подключитесь к серверу, чтобы включить редактирование на этом устройстве.</p>
      <p v-if="workspace.lastSync">Последняя синхронизация {{ new Date(workspace.lastSync).toLocaleString('ru-RU') }}</p>
      <p v-if="workspace.localError || workspace.syncError" class="late" role="alert">{{ workspace.localError || workspace.syncError }}</p>
      <p v-if="message" class="late" role="alert">{{ message }}</p>
      <button class="outline" type="button" :disabled="workspace.syncing" @click="workspace.refresh(true)">Синхронизировать</button>
      <article v-for="issue in workspace.issues" :key="issue.id" class="sync-issue">
        <h3>{{ issue.local?.title || issue.base?.title || 'Задача' }}</h3>
        <p>{{ issue.error }}</p>
        <p v-if="current(issue.task_id)">На сервере: {{ current(issue.task_id)?.title }}</p>
        <label v-for="[key, value] in fields(issue)" :key="key">
          {{ labels[key] }}
          <select @change="selectField(issue.id, key, $event)">
            <option value="local">Локальное: {{ format(value) }}</option>
            <option value="server">Серверное: {{ format(current(issue.task_id)?.[key as keyof Task]) }}</option>
          </select>
        </label>
        <label v-if="issue.status === 'conflict' && issue.local && (['create', 'patch'].includes(issue.action) || current(issue.task_id)?.deleted_at || !current(issue.task_id))">Категория или список
          <select v-model="placement[issue.id]">
            <option value="">Как в локальной версии</option>
            <option value="inbox">Входящие</option>
            <optgroup v-for="category in folders()" :key="category.id" :label="category.name">
              <option :value="'c:' + category.id">{{ category.name }}</option>
              <option v-for="list in lists(category.id)" :key="list.id" :value="'l:' + list.id">{{ list.name }}</option>
            </optgroup>
          </select>
        </label>
        <div class="toolbar">
          <button v-if="issue.status === 'error'" class="outline" type="button" @click="resolve(issue, 'retry')">Повторить отправку</button>
          <button v-if="issue.status === 'conflict' && (issue.action === 'create' || current(issue.task_id) && (!current(issue.task_id)?.deleted_at || ['restore', 'purge'].includes(issue.action)))"
            class="outline" type="button" @click="resolve(issue, 'local')">Сохранить локальную версию</button>
          <button v-if="issue.status === 'conflict' && issue.local && issue.action !== 'create' && (!current(issue.task_id) || current(issue.task_id)?.deleted_at)"
            class="outline" type="button" @click="resolve(issue, 'copy')">Восстановить как новую</button>
          <button class="outline" type="button" @click="resolve(issue, 'server')">Принять серверную версию</button>
        </div>
      </article>
    </div>
  </details>
</template>
