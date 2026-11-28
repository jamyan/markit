<script setup lang="ts">
import { computed, ref } from 'vue'
import { Search, RotateCcw } from 'lucide-vue-next'
import { folderIcon, iconGroups } from './icons'

const icon = defineModel<string>('icon', { required: true })
const color = defineModel<string>('color', { required: true })
const query = ref('')
const open = ref(false)
const entries = iconGroups.flatMap(group => group.icons)
const recent = ref<string[]>(JSON.parse(localStorage.getItem('mark-icons') || '[]'))
const groups = computed(() => {
  const search = query.value.trim().toLowerCase()
  if (search) return iconGroups.map(group => ({
    ...group, icons: group.icons.filter(item => `${item.key} ${item.label}`.toLowerCase().includes(search)),
  })).filter(group => group.icons.length)
  const recentIcons = recent.value.flatMap(key => entries.filter(item => item.key === key))
  return recentIcons.length ? [{ name: 'Недавние', icons: recentIcons }, ...iconGroups] : iconGroups
})
function choose(key: string) {
  icon.value = key
  recent.value = [key, ...recent.value.filter(item => item !== key)].slice(0, 8)
  localStorage.setItem('mark-icons', JSON.stringify(recent.value))
  open.value = false
}
</script>

<template>
  <div class="icon-picker">
    <button type="button" class="outline" :aria-expanded="open" @click="open = !open">
      <component :is="folderIcon(icon)" :style="{ color }" /> Выбрать иконку
    </button>
    <label class="color-picker">Цвет <input v-model="color" type="color"></label>
    <button type="button" class="icon-button" title="Иконка по умолчанию" aria-label="Иконка по умолчанию" @click="choose('Folder')"><RotateCcw /></button>
  </div>
  <div v-if="open" class="icon-catalog">
    <label class="search-box"><Search /><input v-model="query" placeholder="Найти иконку" aria-label="Найти иконку"></label>
    <p v-if="!groups.length">Иконки не найдены</p>
    <section v-for="group in groups" :key="group.name">
      <h4>{{ group.name }}</h4>
      <div class="icon-grid">
        <button v-for="item in group.icons" :key="item.key" type="button" class="icon-button" :title="item.label" :aria-label="item.label" :aria-pressed="item.key === icon" @click="choose(item.key)">
          <component :is="folderIcon(item.key)" />
        </button>
      </div>
    </section>
  </div>
</template>
