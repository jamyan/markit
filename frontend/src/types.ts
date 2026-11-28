export interface Reminder {
  kind: 'planned' | 'deadline' | 'absolute' | 'overdue'
  minutes_before?: number
  at?: string
  daily?: boolean
}

export interface Recurrence {
  frequency: '' | 'daily' | 'weekly' | 'monthly' | 'yearly' | 'weekdays' | 'weekends' | 'custom'
  interval?: number
  mode?: 'schedule' | 'completion'
  weekdays?: number[]
  month_day?: number
  ordinal?: number
  dates?: string[]
  until?: string
  count?: number
}

export interface Task {
  id: string
  title: string
  description: string
  category_id: string | null
  list_id: string | null
  parent_id: string | null
  planned_date: string | null
  planned_time: string | null
  deadline: string | null
  priority: 0 | 1 | 2 | 3
  position: number
  created_at: string
  updated_at: string
  completed_at: string | null
  deleted_at: string | null
  recurrence: Partial<Recurrence> | null
  reminders: Reminder[] | null
  series_id?: string | null
  skipped_at?: string | null
  paused_at?: string | null
}

export interface Folder {
  id: string
  name: string
  color: string
  icon: string
  position: number
  archived_at: string | null
  deleted_at: string | null
  category_id?: string
}

export interface Notice {
  id: string
  title: string
  body: string
  task_id?: string
  created_at: string
  read_at?: string | null
}

export interface State {
  tasks: Task[]
  categories: Folder[]
  lists: Folder[]
  notifications: Notice[]
  settings: Record<string, unknown>
}

export type TaskPatch = Partial<Pick<Task, 'title' | 'description' | 'category_id' | 'list_id' | 'parent_id' |
  'planned_date' | 'planned_time' | 'deadline' | 'priority' | 'position' | 'recurrence' | 'reminders' | 'completed_at'>>
