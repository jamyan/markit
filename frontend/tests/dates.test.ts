import { test } from 'node:test'
import assert from 'node:assert/strict'
import { addDays, dateKey, formatTaskDate, formatTaskTime, nextMonday, taskDateStatus } from '../src/dates.ts'

test('uses the selected task date and time formats', () => {
  assert.equal(formatTaskDate('2026-11-28', true), '28.11.2026')
  assert.equal(formatTaskTime('18:30:00', true), '6:30 PM')
  assert.equal(formatTaskTime('00:15:00', true), '12:15 AM')
  assert.equal(formatTaskTime('18:30:00'), '18:30')
})

test('uses the configured local day instead of the UTC day', () => {
  assert.equal(dateKey(new Date('2026-12-31T17:00:00Z'), 'Asia/Irkutsk'), '2027-01-01')
})

test('adds calendar days across leap day and year boundary', () => {
  assert.equal(addDays('2028-02-28', 1), '2028-02-29')
  assert.equal(addDays('2027-12-31', 1), '2028-01-01')
})

test('next Monday moves forward by one week when today is Monday', () => {
  assert.equal(nextMonday('2026-11-30'), '2026-12-07')
  assert.equal(nextMonday('2026-11-29'), '2026-11-30')
})

test('tracks schedule and deadline delays independently', () => {
  assert.deepEqual(taskDateStatus('2026-11-26', '2026-11-27', '2026-11-28'), { planDays: 2, deadlineDays: 1 })
  assert.deepEqual(taskDateStatus(null, '2026-11-28', '2026-11-28'), { planDays: 0, deadlineDays: 0 })
})
