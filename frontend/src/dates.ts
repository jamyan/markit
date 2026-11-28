const dayMilliseconds = 86_400_000

export function dateKey(date = new Date(), timeZone?: string) {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date)
  const get = (type: string) => parts.find(part => part.type === type)?.value
  return `${get('year')}-${get('month')}-${get('day')}`
}

export function addDays(date: string, amount: number) {
  return new Date(Date.parse(date) + amount * dayMilliseconds).toISOString().slice(0, 10)
}

export function nextMonday(date: string) {
  return addDays(date, (8 - new Date(date).getUTCDay()) % 7 || 7)
}

export function taskDateStatus(plan: string | null, deadline: string | null, today: string) {
  const overdue = (date: string | null) => date ? Math.max(0, (Date.parse(today) - Date.parse(date.slice(0, 10))) / dayMilliseconds) : 0
  return { planDays: overdue(plan), deadlineDays: overdue(deadline) }
}

export function formatDay(date: string, options: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'long' }) {
  return new Intl.DateTimeFormat('ru-RU', { ...options, timeZone: 'UTC' }).format(new Date(date.slice(0, 10)))
}

export function formatTaskDate(date: string, numeric = false) {
  return formatDay(date, numeric
    ? { day: '2-digit', month: '2-digit', year: 'numeric' }
    : { day: 'numeric', month: 'short' })
}

export function formatTaskTime(time: string, twelveHour = false) {
  if (!twelveHour) return time.slice(0, 5)
  const [hour, minute] = time.slice(0, 5).split(':')
  const value = Number(hour)
  return `${value % 12 || 12}:${minute} ${value < 12 ? 'AM' : 'PM'}`
}
