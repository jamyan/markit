const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')
const assert = require('node:assert/strict')
const { setTimeout: delay } = require('node:timers/promises')

const origin = new URL(process.env.MARKIT_TEST_URL || 'http://127.0.0.1:4184').origin
const credentials = { username: process.env.MARKIT_TEST_USERNAME, password: process.env.MARKIT_TEST_PASSWORD }
const originHeader = { Origin: origin }

async function waitFor(test, message) {
  const deadline = Date.now() + 25000
  do {
    const result = await test()
    if (result) return result
    await delay(150)
  } while (Date.now() < deadline)
  assert.fail(message)
}

async function logIn(context) {
  const response = await context.request.post(origin + '/api/auth/login', { data: credentials, headers: originHeader })
  assert.ok(response.ok(), await response.text())
}

async function serverState(context) {
  const response = await context.request.get(origin + '/api/state')
  assert.ok(response.ok(), await response.text())
  return response.json()
}

async function createRemote(context, title) {
  const response = await context.request.post(origin + '/api/tasks', {
    headers: originHeader, data: { title, planned_date: await dateInWorkspace(context) },
  })
  assert.ok(response.ok(), await response.text())
  return response.json()
}

async function dateInWorkspace(context) {
  const settings = (await serverState(context)).settings
  return new Intl.DateTimeFormat('sv', { dateStyle: 'short', timeZone: settings.timezone || 'Asia/Irkutsk' }).format(new Date())
}

async function patchRemote(context, task, data) {
  const response = await context.request.patch(origin + '/api/tasks/' + task.id, { data, headers: originHeader })
  assert.ok(response.ok(), await response.text())
}

async function remoteGroup(context, kind, data) {
  const response = await context.request.post(origin + '/api/' + kind, { data, headers: originHeader })
  assert.ok(response.ok(), await response.text())
  return response.json()
}

async function removeRemote(context, kind, id) {
  const response = await context.request.delete(origin + '/api/' + kind + '/' + id, { headers: originHeader })
  assert.ok(response.ok(), await response.text())
}

async function localQueue(page) {
  return page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const open = indexedDB.open('mark-it', 2)
      open.onsuccess = () => resolve(open.result)
      open.onerror = () => reject(open.error)
    })
    const get = key => new Promise((resolve, reject) => {
      const request = db.transaction('workspaces').objectStore('workspaces').get(key)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    try {
      const control = await get('control')
      const workspace = control?.owner && await get('owner:' + control.owner)
      return workspace?.queue ?? []
    } finally {
      db.close()
    }
  })
}

async function startPage(context) {
  const page = await context.newPage()
  await page.goto(origin)
  await page.getByRole('heading', { name: 'Сегодня', level: 1 }).waitFor()
  return page
}

const taskButton = (page, title) => page.getByRole('button', { name: new RegExp(title) })

async function createLocal(page, title) {
  const quick = page.getByLabel('Название новой задачи')
  await quick.fill(title)
  await quick.press('Enter')
  await taskButton(page, title).waitFor()
}

async function editDescription(page, title, text) {
  await taskButton(page, title).click()
  const editor = page.getByRole('complementary', { name: 'Редактор задачи' })
  await editor.getByLabel('Описание Markdown').fill(text)
  await editor.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await page.getByRole('status').filter({ hasText: 'Задача сохранена' }).waitFor()
  await editor.getByRole('button', { name: 'Закрыть задачу' }).click()
}

async function main() {
  if (!credentials.username || !credentials.password) throw new Error('Set credentials for a disposable test account')
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined })
  const suffix = Date.now()
  const conflictTitle = 'Конфликт ' + suffix
  const mergeTitle = 'Объединение ' + suffix
  const deletedTitle = 'Удалено на сервере ' + suffix
  const movedTitle = 'Удалённый список ' + suffix
  const quotaTitle = 'Ошибка хранилища ' + suffix
  const tabFirst = 'Первая вкладка ' + suffix
  const tabSecond = 'Вторая вкладка ' + suffix
  const sessionTitle = 'Истекшая сессия ' + suffix
  const uncertainTitle = 'Потерянный ответ ' + suffix
  let phase = 'initial setup'
  try {
    const context = await browser.newContext({ serviceWorkers: 'block' })
    const device = await browser.newContext()
    context.setDefaultTimeout(12000)
    device.setDefaultTimeout(12000)
    await logIn(context)
    await logIn(device)
    const conflict = await createRemote(device, conflictTitle)
    const merge = await createRemote(device, mergeTitle)
    const deleted = await createRemote(device, deletedTitle)
    const moved = await createRemote(device, movedTitle)
    const category = await remoteGroup(device, 'categories', { name: 'Категория конфликта ' + suffix })
    const list = await remoteGroup(device, 'lists', { name: 'Список конфликта ' + suffix, category_id: category.id })
    const first = await startPage(context)
    const second = await startPage(context)
    await taskButton(first, conflictTitle).waitFor()
    phase = 'atomic quota failure and concurrent offline writes'
    await context.setOffline(true)
    await first.evaluate(() => {
      const put = IDBObjectStore.prototype.put
      IDBObjectStore.prototype.put = function (value, key) {
        if (this.name === 'workspaces' && String(key).startsWith('owner:')) {
          IDBObjectStore.prototype.put = put
          throw new DOMException('Недостаточно места', 'QuotaExceededError')
        }
        return put.call(this, value, key)
      }
    })
    const quick = first.getByLabel('Название новой задачи')
    await quick.fill(quotaTitle)
    await quick.press('Enter')
    await first.getByRole('status').filter({ hasText: 'Недостаточно места' }).waitFor()
    assert.equal(await taskButton(first, quotaTitle).count(), 0)
    assert.ok(!(await localQueue(first)).some(op => op.local?.title === quotaTitle))
    await Promise.all([createLocal(first, tabFirst), createLocal(second, tabSecond)])
    await Promise.all([taskButton(second, tabFirst).waitFor(), taskButton(first, tabSecond).waitFor()])
    phase = 'multi-device conflict, merge and resolution'
    await editDescription(first, conflictTitle, 'локальная версия')
    await editDescription(first, mergeTitle, 'независимое поле')
    await editDescription(first, deletedTitle, 'сохранить после удаления')
    await taskButton(first, movedTitle).click()
    const editor = first.getByRole('complementary', { name: 'Редактор задачи' })
    await editor.getByLabel('Категория или список').selectOption('l:' + list.id)
    await editor.getByRole('button', { name: 'Сохранить', exact: true }).click()
    await first.getByRole('status').filter({ hasText: 'Задача сохранена' }).waitFor()
    await editor.getByRole('button', { name: 'Закрыть задачу' }).click()
    await patchRemote(device, conflict, { description: 'версия сервера' })
    await patchRemote(device, merge, { priority: 3 })
    await removeRemote(device, 'tasks', deleted.id)
    await removeRemote(device, 'lists', list.id)
    await context.setOffline(false)
    await waitFor(async () => (await localQueue(first)).some(op => op.task_id === conflict.id && op.status === 'conflict'),
      'Concurrent edits to the same field did not produce a persistent conflict')
    await waitFor(async () => {
      const { tasks } = await serverState(device)
      return tasks.filter(task => task.title === tabFirst).length === 1
        && tasks.filter(task => task.title === tabSecond).length === 1
        && tasks.some(task => task.id === merge.id && task.description === 'независимое поле' && task.priority === 3)
    }, 'Independent tasks did not sync after a conflict')
    assert.equal((await serverState(device)).tasks.find(task => task.id === conflict.id).description, 'версия сервера')
    await first.reload()
    await waitFor(async () => (await localQueue(first)).some(op => op.task_id === conflict.id && op.status === 'conflict'),
      'Conflict vanished after reload')
    await first.locator('.sync-status summary').click()
    const issue = title => first.locator('.sync-issue').filter({ has: first.getByRole('heading', { name: title, exact: true }) })
    await issue(conflictTitle).getByRole('button', { name: 'Принять серверную версию' }).click()
    await issue(deletedTitle).getByRole('button', { name: 'Восстановить как новую' }).click()
    await issue(movedTitle).getByLabel('Категория или список').selectOption('c:' + category.id)
    await issue(movedTitle).getByRole('button', { name: 'Сохранить локальную версию' }).click()
    await waitFor(async () => {
      const { tasks } = await serverState(device)
      return tasks.some(task => task.title === deletedTitle && task.id !== deleted.id && !task.deleted_at
        && task.description === 'сохранить после удаления')
        && tasks.some(task => task.id === moved.id && !task.list_id && task.category_id === category.id)
        && (await localQueue(first)).length === 0
    }, 'Conflict choices did not keep server version, recreate deleted task, and select replacement folder')

    phase = 'expired session'
    await context.setOffline(true)
    await createLocal(first, sessionTitle)
    const sessionEntry = (await localQueue(first)).find(op => op.local?.title === sessionTitle)
    assert.ok(sessionEntry)
    await context.clearCookies()
    await context.setOffline(false)
    await first.getByText('Войдите, чтобы возобновить синхронизацию.').waitFor()
    assert.ok((await localQueue(first)).some(op => op.id === sessionEntry.id))
    assert.ok(!(await serverState(device)).tasks.some(task => task.title === sessionTitle))
    await first.locator('form.sync-login').getByLabel('Логин').fill(credentials.username)
    await first.locator('form.sync-login').getByLabel('Пароль').fill(credentials.password)
    await first.locator('form.sync-login').getByRole('button', { name: 'Войти' }).click()
    await waitFor(async () => (await serverState(device)).tasks.filter(task => task.title === sessionTitle).length === 1,
      'Signing back in did not drain the same account’s queue')

    phase = 'lost acknowledgement'
    const requests = []
    await context.route('**/api/sync/tasks', async route => {
      const operation = route.request().postDataJSON()
      if (operation.data?.title !== uncertainTitle) return route.continue()
      const response = await route.fetch()
      requests.push({ id: operation.id, status: response.status() })
      if (requests.length === 1) return route.abort('connectionreset')
      return route.fulfill({ response })
    })
    await createLocal(first, uncertainTitle)
    await waitFor(async () => requests.length >= 2 && !(await localQueue(first)).some(op => op.local?.title === uncertainTitle),
      'A committed request with a lost response did not retry and clear')
    assert.equal(requests[0].id, requests[1].id)
    assert.ok(requests.every(item => item.status === 200))
    assert.equal((await serverState(device)).tasks.filter(task => task.title === uncertainTitle).length, 1)

    phase = 'backlog'
    const backlog = Array.from({ length: 80 }, (_, index) => `Очередь ${suffix} ${String(index).padStart(3, '0')}`)
    await context.setOffline(true)
    await Promise.all([first, second].map(async (page, tab) => {
      for (const title of backlog.filter((_, index) => index % 2 === tab)) await createLocal(page, title)
    }))
    assert.equal((await localQueue(first)).length, backlog.length)
    await context.setOffline(false)
    await waitFor(async () => !(await localQueue(first)).length, 'The offline backlog did not drain')
    const titles = (await serverState(device)).tasks.filter(task => task.title.startsWith('Очередь ' + suffix)).map(task => task.title)
    assert.deepEqual(titles.sort(), backlog)
    console.log('Browser: quota failure, concurrent tabs, multi-device merge/conflict, expired session, lost acknowledgement and an 80-operation backlog passed')
  } catch (error) {
    throw new Error('Offline browser scenario failed during ' + phase, { cause: error })
  } finally {
    await browser.close()
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
