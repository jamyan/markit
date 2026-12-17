<script setup lang="ts">
import { Pencil, Check, ChevronDown, ChevronRight, Flag, GripVertical, Link2, MoreHorizontal, Repeat2 } from 'lucide-vue-next'
import { formatTaskDate, formatTaskTime, taskDateStatus } from './dates'
import type { Task } from './types'
import { computed } from 'vue'

const props = defineProps<{ task: Task; today: string; selected: boolean; checked: boolean; selecting: boolean;
  dragging: boolean; draggable: boolean; progress?: string; open: boolean; folder?: string; depth: number;
  numericDates?: boolean; twelveHour?: boolean; sectionDate?: string }>()
const emit = defineEmits<{
  open: []; complete: []; toggle: []; select: []; context: [event: MouseEvent]; drag: [event: DragEvent];
  drop: [event: DragEvent]; dragend: [];
  touchStart: []; touchDrop: [event: PointerEvent];
}>()
const delay = computed(() => taskDateStatus(props.task.planned_date, props.task.deadline, props.today))
const showDate = computed(() => Boolean(props.task.planned_date && props.task.planned_date !== props.sectionDate))
function startTouch(event: PointerEvent) {
  if (event.pointerType !== 'mouse' && event.currentTarget instanceof HTMLElement) {
    event.currentTarget.setPointerCapture(event.pointerId)
    emit('touchStart')
  }
}
</script>

<template>
  <div class="task-row" :data-task-id="task.id" :class="{ 'row-active': selected, 'row-dragging': dragging }"
    :style="{ '--indent': `${Math.min(depth, 6) * 15}px` }"
    @dragover.prevent @drop.stop="emit('drop', $event)" @contextmenu.prevent="emit('context', $event)">
    <span v-if="draggable" class="grip" draggable="true" aria-hidden="true"
      @dragstart="emit('drag', $event)" @dragend="emit('dragend')"
      @pointerdown="startTouch"
      @pointerup="$event.pointerType !== 'mouse' && emit('touchDrop', $event)"
      @pointercancel="emit('dragend')"><GripVertical /></span>
    <button v-if="progress" class="icon-button tree-toggle" type="button" :title="open ? 'Свернуть подзадачи' : 'Развернуть подзадачи'"
      :aria-expanded="open" :aria-label="open ? 'Свернуть подзадачи' : 'Развернуть подзадачи'" @click="emit('toggle')">
      <ChevronDown v-if="open" /><ChevronRight v-else />
    </button>
    <button v-if="!task.deleted_at" class="task-check" type="button" :aria-pressed="selecting ? checked : Boolean(task.completed_at || task.skipped_at)"
      :title="selecting ? 'Выделить задачу' : task.completed_at || task.skipped_at ? 'Вернуть в работу' : 'Выполнить'"
      :aria-label="selecting ? 'Выделить задачу' : task.completed_at || task.skipped_at ? 'Вернуть в работу' : 'Выполнить'"
      @click="selecting ? emit('select') : emit('complete')">
      <Check v-if="selecting ? checked : task.completed_at || task.skipped_at" />
    </button>
    <button type="button" class="task-content" :aria-expanded="progress && !selecting ? open : undefined"
      @click="selecting ? emit('select') : progress ? emit('toggle') : emit('open')">
      <span class="task-title" :class="{ completed: task.completed_at || task.skipped_at }">{{ task.title }}</span>
      <span v-if="folder || showDate || task.planned_time || task.deadline || task.recurrence?.frequency || task.series_id || progress || task.skipped_at" class="task-meta">
        <span v-if="task.skipped_at">Пропущено</span>
        <span v-if="task.paused_at">Серия на паузе</span>
        <span v-if="folder">{{ folder }}</span>
        <span v-if="task.planned_date && (showDate || task.planned_time)" :class="{ late: delay.planDays && !task.completed_at }">
          <span v-if="showDate">{{ formatTaskDate(task.planned_date, numericDates) }}</span><span v-if="task.planned_time">{{ showDate ? '· ' : '' }}{{ formatTaskTime(task.planned_time, twelveHour) }}</span>
          <span v-if="delay.planDays && !task.completed_at"> · план +{{ delay.planDays }} дн.</span>
        </span>
        <span v-if="task.deadline" :class="{ late: delay.deadlineDays && !task.completed_at }">
          Дедлайн {{ formatTaskDate(task.deadline, numericDates) }}
          <span v-if="delay.deadlineDays && !task.completed_at"> · +{{ delay.deadlineDays }} дн.</span>
        </span>
        <span v-if="task.recurrence?.frequency || task.series_id" title="Повторяющаяся задача"><Repeat2 /></span>
        <span v-if="progress" title="Прогресс подзадач"><Link2 /> {{ progress }}</span>
      </span>
    </button>
    <button v-if="progress && !selecting" type="button" class="icon-button" aria-label="Открыть задачу" title="Открыть задачу" @click="emit('open')"><Pencil /></button>
    <Flag v-if="task.priority" class="priority-flag" :class="`priority-${task.priority}`"
      role="img" :aria-label="['', 'Низкий приоритет', 'Средний приоритет', 'Высокий приоритет'][task.priority]" />
    <button type="button" class="icon-button row-more" title="Действия с задачей" aria-label="Действия с задачей" @click.stop="emit('context', $event)"><MoreHorizontal /></button>
  </div>
</template>
