const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')
const assert = require('node:assert/strict')
const { mkdtemp, realpath, rm } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { basename, dirname, join } = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')

async function main() {
  const origin = new URL(process.env.MARKIT_TEST_URL || 'http://127.0.0.1:4183').origin
  const username = process.env.MARKIT_TEST_USERNAME
  const password = process.env.MARKIT_TEST_PASSWORD
  if (!username || !password) throw new Error('Set credentials for a disposable test account')
  const temporary = await realpath(tmpdir())
  const profile = await realpath(await mkdtemp(join(temporary, 'markit-pwa-')))
  const launch = async () => {
    const context = await chromium.launchPersistentContext(profile, {
      executablePath: process.env.CHROME_PATH || undefined, headless: true,
    })
    context.setDefaultTimeout(10000)
    return context
  }
  let context
  async function createGroup(kind, data) {
    const response = await context.request.post(origin + '/api/' + kind, { data, headers: { Origin: origin } })
    assert.ok(response.ok(), await response.text())
    return response.json()
  }
  async function serverTasks() {
    const response = await context.request.get(origin + '/api/state')
    assert.ok(response.ok(), await response.text())
    return (await response.json()).tasks
  }
  async function waitForServer(predicate, diagnose = async () => '') {
    const deadline = Date.now() + 45000
    do {
      const tasks = await serverTasks()
      if (predicate(tasks)) return tasks
      await delay(250)
    } while (Date.now() < deadline)
    assert.fail('Expected changes did not appear on the server. ' + await diagnose())
  }
  try {
    context = await launch()
    let page = context.pages()[0]
    await page.goto(origin + '/mark.svg')
    await page.evaluate(() => new Promise((resolve, reject) => {
      const open = indexedDB.open('mark-it', 1)
      open.onupgradeneeded = () => open.result.createObjectStore('cache')
      open.onerror = () => reject(open.error)
      open.onsuccess = () => {
        const db = open.result
        const write = db.transaction('cache', 'readwrite')
        write.objectStore('cache').put({
          tasks: [], categories: [], lists: [], notifications: [], settings: { timezone: 'Asia/Irkutsk' },
        }, 'state')
        write.oncomplete = () => { db.close(); resolve() }
        write.onerror = () => { db.close(); reject(write.error) }
      }
    }))
    const stateRoute = '**/api/state'
    await page.route(stateRoute, route => route.abort('internetdisconnected'))
    await page.goto(origin)
    await page.getByText('Нет связи с сервером', { exact: true }).waitFor()
    assert.equal(await page.getByLabel('Название новой задачи').count(), 0)
    await page.unroute(stateRoute)
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await page.getByLabel('Логин', { exact: true }).fill(username)
    await page.getByLabel('Пароль', { exact: true }).fill(password)
    await page.getByRole('button', { name: 'Войти', exact: true }).click()
    await page.getByRole('heading', { name: 'Сегодня', level: 1 }).waitFor()
    const suffix = Date.now()
    const category = await createGroup('categories', { name: 'Категория PWA ' + suffix })
    const other = await createGroup('categories', { name: 'Другая категория PWA ' + suffix })
    const list = await createGroup('lists', { name: 'Список PWA ' + suffix, category_id: category.id })
    const otherList = await createGroup('lists', { name: 'Другой список PWA ' + suffix, category_id: other.id })
    await page.reload()
    await page.getByRole('navigation', { name: 'Задачи' }).waitFor()
    await page.locator('.folders').getByText(other.name, { exact: true }).waitFor()

    const online = 'Загруженная задача ' + suffix
    const title = 'Новая офлайн-задача ' + suffix
    const revised = 'Обновлённая офлайн-задача ' + suffix
    const rowButton = name => page.getByRole('button', { name: new RegExp(name) })
    async function createTask(name) {
      const input = page.getByLabel('Название новой задачи')
      await input.fill(name)
      await input.press('Enter')
      await rowButton(name).waitFor()
    }
    await createTask(online)
    const original = (await waitForServer(tasks => tasks.some(task => task.title === online))).find(task => task.title === online)
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller))
    await context.setOffline(true)
    await page.reload()
    await rowButton(online).waitFor()
    const manifest = await page.evaluate(async () => {
      const manifest = await (await fetch('/manifest.webmanifest')).json()
      const icons = await Promise.all(manifest.icons.map(async icon => (await fetch(icon.src)).ok))
      return { display: manifest.display, icons }
    })
    assert.equal(manifest.display, 'standalone')
    assert.ok(manifest.icons.length && manifest.icons.every(Boolean))

    await createTask(title)
    await rowButton(title).click()
    const editor = page.getByRole('complementary', { name: 'Редактор задачи' })
    const location = editor.getByLabel('Категория или список')
    const save = editor.getByRole('button', { name: 'Сохранить', exact: true })
    await editor.getByLabel('Название', { exact: true }).fill(revised)
    await editor.getByLabel('Описание Markdown').fill('Изменено без сети')
    await editor.getByLabel('Приоритет').selectOption('3')
    for (const value of ['c:' + category.id, 'c:' + other.id, 'l:' + list.id, 'l:' + otherList.id, 'c:' + other.id, 'l:' + otherList.id]) {
      await location.selectOption(value)
      const form = await editor.locator('form.editor-body').elementHandle()
      await save.click()
      await page.waitForFunction(element => !element.isConnected, form)
      await page.getByRole('status').filter({ hasText: 'Задача сохранена' }).waitFor()
    }
    await editor.getByRole('button', { name: 'Закрыть задачу' }).click()
    await page.locator('.task-row').filter({ hasText: revised }).getByRole('button', { name: 'Выполнить', exact: true }).click()
    await page.getByRole('status').filter({ hasText: 'Задача выполнена' }).waitFor()
    await page.getByRole('button', { name: 'Отменить', exact: true }).click()
    await page.locator('.task-row').filter({ hasText: revised }).getByRole('button', { name: 'Выполнить', exact: true }).waitFor()
    await rowButton(online).click()
    await editor.getByRole('button', { name: 'Удалить задачу' }).click()
    await rowButton(online).waitFor({ state: 'hidden' })
    await rowButton(revised).waitFor()

    const rejected = 'Не сохранена из-за квоты ' + suffix
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put
      IDBObjectStore.prototype.put = function (value, key) {
        if (this.name === 'workspaces' && value?.view?.tasks?.some(task => task.title.startsWith('Не сохранена из-за квоты '))) {
          IDBObjectStore.prototype.put = put
          throw new DOMException('Недостаточно места для тестовой записи', 'QuotaExceededError')
        }
        return put.call(this, value, key)
      }
    })
    const quick = page.getByLabel('Название новой задачи')
    await quick.fill(rejected)
    await quick.press('Enter')
    await page.getByText('Недостаточно места для тестовой записи', { exact: true }).waitFor()
    assert.equal(await rowButton(rejected).count(), 0)
    assert.equal(await quick.inputValue(), rejected)

    await context.close()
    context = await launch()
    await context.setOffline(true)
    page = context.pages()[0]
    await page.goto(origin + '/today')
    await rowButton(revised).waitFor()
    assert.equal(await rowButton(online).count(), 0)
    await rowButton(revised).click()
    const reopenedEditor = page.getByRole('complementary', { name: 'Редактор задачи' })
    assert.equal(await reopenedEditor.getByLabel('Описание Markdown').inputValue(), 'Изменено без сети')
    assert.equal(await reopenedEditor.getByLabel('Категория или список').inputValue(), 'l:' + otherList.id)
    assert.equal(await reopenedEditor.getByLabel('Приоритет').inputValue(), '3')

    await page.evaluate(() => Object.defineProperty(navigator, 'onLine', { value: false, configurable: true }))
    await context.setOffline(false)
    const synced = await waitForServer(tasks => tasks.some(task => task.id === original.id && task.deleted_at)
      && tasks.some(task => task.title === revised && task.list_id === otherList.id && !task.completed_at),
    () => page.locator('body').innerText())
    const matches = synced.filter(task => task.title === revised)
    assert.equal(matches.length, 1)
    assert.equal(matches[0].description, 'Изменено без сети')
    assert.equal(matches[0].priority, 3)
    assert.equal(matches[0].category_id, other.id)
    assert.equal(synced.some(task => task.title === title), false)
    assert.equal(synced.some(task => task.title === rejected), false)
    console.log('Production PWA: offline shell and task changes, quota error, browser restart and automatic sync passed')
  } finally {
    await context?.close()
    if (dirname(profile) === temporary && basename(profile).startsWith('markit-pwa-')) {
      await rm(profile, { recursive: true, force: true })
    }
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
