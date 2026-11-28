import assert from 'node:assert/strict'
import test from 'node:test'
import { applyTaskOperation, changedTaskFields, createDuplicateIds } from '../src/taskProjection.ts'
import type { TaskOperation } from '../src/taskProjection.ts'
import type { Folder, State, Task } from '../src/types.ts'

const stamp = '2026-11-28T08:00:00.000Z'
const task = (id: string, data: Partial<Task> = {}): Task => ({
  id, title: id, description: '', category_id: null, list_id: null, parent_id: null, planned_date: null,
  planned_time: null, deadline: null, priority: 0, position: 0, created_at: stamp, updated_at: stamp,
  completed_at: null, deleted_at: null, recurrence: null, reminders: [], ...data,
})
const folder = (id: string, category_id?: string): Folder => ({
  id, category_id, name: id, color: '', icon: '', position: 0, archived_at: null, deleted_at: null,
})
const workspace = (tasks: Task[] = []): State => ({
  tasks, categories: [folder('a'), folder('b')], lists: [folder('x', 'a'), folder('y', 'b')], notifications: [], settings: {},
})
function apply(state: State, action: TaskOperation['action'], task_id: string, data?: TaskOperation['data'], options?: Partial<TaskOperation>) {
  return applyTaskOperation(state, {
    id: 'operation', task_id, action, data, base: state.tasks.find(item => item.id === task_id) ?? null,
    createdAt: stamp, ...options,
  })
}

test('creates and edits a task without any server records', () => {
  const empty = workspace()
  const created = apply(empty, 'create', 'new', { title: ' Новая ', list_id: 'x' })
  const edited = apply(created, 'patch', 'new', { description: 'Описание', priority: 2, planned_date: '2026-11-30', planned_time: '06:10' })
  assert.equal(empty.tasks.length, 0)
  assert.equal(created.tasks[0].description, '')
  assert.deepEqual(edited.tasks[0], task('new', {
    title: 'Новая', category_id: 'a', list_id: 'x', description: 'Описание', priority: 2,
    planned_date: '2026-11-30', planned_time: '06:10',
  }))
})

test('moves a task and its descendants between lists, a category, and inbox', () => {
  const start = workspace([task('root', { list_id: 'x', category_id: 'a' }), task('child', { parent_id: 'root', list_id: 'x', category_id: 'a' })])
  const list = apply(start, 'patch', 'root', { list_id: 'y' })
  const category = apply(list, 'patch', 'root', { category_id: 'a' })
  const inbox = apply(category, 'patch', 'root', { category_id: null, list_id: null })
  assert.deepEqual(list.tasks.map(item => [item.category_id, item.list_id]), [['b', 'y'], ['b', 'y']])
  assert.deepEqual(category.tasks.map(item => [item.category_id, item.list_id]), [['a', null], ['a', null]])
  assert.deepEqual(inbox.tasks.map(item => [item.category_id, item.list_id]), [[null, null], [null, null]])
  assert.throws(() => apply(inbox, 'patch', 'root', { parent_id: 'child' }), /родительская/)
  assert.throws(() => apply(inbox, 'patch', 'root', { list_id: 'lost' }), /Список недоступен/)
})

test('handles sequential completion, reopening, and trash operations', () => {
  const start = workspace([task('root'), task('child', { parent_id: 'root' })])
  assert.throws(() => apply(start, 'complete', 'root'), /подзадачи/)
  const completed = apply(start, 'complete', 'root', undefined, { confirm: true })
  assert.equal(completed.tasks[0].completed_at, stamp)
  const reopened = apply(completed, 'reopen', 'root')
  assert.equal(reopened.tasks[0].completed_at, null)
  const deleted = apply(reopened, 'delete', 'root')
  assert.deepEqual(deleted.tasks.map(item => item.deleted_at), [stamp, stamp])
  assert.throws(() => apply(deleted, 'restore', 'child'), /корзину/)
  assert.deepEqual(apply(deleted, 'restore', 'root').tasks.map(item => item.deleted_at), [null, null])
  assert.equal(apply(deleted, 'purge', 'root').tasks.length, 0)
})

test('duplicates a live tree with stable client identifiers', () => {
  const state = workspace([task('root'), task('child', { parent_id: 'root' }), task('trash', { parent_id: 'root', deleted_at: stamp })])
  const ids = createDuplicateIds(state, 'root')
  assert.deepEqual(Object.keys(ids), ['root', 'child'])
  assert.match(ids.root, /^[\da-f-]{36}$/)
  const result = apply(state, 'duplicate', 'root', { ids })
  assert.equal(result.tasks.find(item => item.id === ids.child)?.parent_id, ids.root)
  assert.deepEqual(apply(state, 'duplicate', 'root', { ids }), result)
})

test('preserves known repeat occurrences and projects edits across a series', () => {
  const series = { series_id: 'series', planned_date: '2026-11-28', recurrence: { frequency: 'daily' as const, mode: 'schedule' as const } }
  const source = workspace([task('first', series), task('following', { ...series, planned_date: '2026-11-29' })])
  const edited = apply(source, 'patch', 'first', { priority: 3 }, { scope: 'future' })
  assert.deepEqual(edited.tasks.map(item => item.priority), [3, 3])
  const paused = apply(edited, 'pause', 'first')
  assert.deepEqual(paused.tasks.map(item => item.paused_at), [stamp, stamp])
  assert.deepEqual(apply(paused, 'resume', 'first').tasks.map(item => item.paused_at), [null, null])
})

test('editor patch omits unchanged fields formatted for date and recurrence controls', () => {
  const original = task('one', {
    planned_time: '12:30:00',
    recurrence: { frequency: 'weekly', interval: 1, mode: 'completion', weekdays: [1, 3] },
    reminders: [{ kind: 'absolute', at: '2026-11-28T18:00:00+08:00', daily: false, minutes_before: 0 }],
  })
  assert.deepEqual(changedTaskFields(original, {
    title: 'one', planned_time: '12:30', description: 'Изменение',
    recurrence: { weekdays: [3, 1], mode: 'completion', frequency: 'weekly' },
    reminders: [{ kind: 'absolute', at: '2026-11-28T18:00' }],
  }), { description: 'Изменение' })
})
