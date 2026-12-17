const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')
const assert = require('node:assert/strict')

;(async () => {
  const base = process.env.MARKIT_TEST_URL || 'http://127.0.0.1:5173'
  const username = process.env.MARKIT_TEST_USERNAME
  const password = process.env.MARKIT_TEST_PASSWORD
  if (!username || !password) throw new Error('Set credentials for a disposable test account')
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, headless: true })
  const desktop = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  desktop.setDefaultTimeout(10000)
  mobile.setDefaultTimeout(10000)
  const errors = []
  const created = `Проверка Mark it ${Date.now()}`
  async function signIn(page) {
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(base)
    await page.getByLabel('Логин', { exact: true }).fill(username)
    await page.getByLabel('Пароль', { exact: true }).fill(password)
    await page.getByRole('button', { name: 'Войти', exact: true }).click()
    await page.getByRole('heading', { name: 'Сегодня', level: 1 }).waitFor()
  }
  try {
    await signIn(desktop)
    const sidebar = desktop.getByRole('navigation', { name: 'Задачи', exact: true })
    for (const name of ['Сегодня', 'Завтра', 'Следующие 7 дней', 'Календарь']) {
      await sidebar.getByRole('button', { name, exact: true }).waitFor()
    }
    assert.equal(await sidebar.getByText(/планирование/i).count(), 0)
    await desktop.goto(base + '/planning')
    await desktop.waitForURL('**/today')
    await desktop.getByLabel('Название новой задачи').fill(created)
    await desktop.getByLabel('Название новой задачи').press('Enter')
    await desktop.getByRole('button', { name: new RegExp(created) }).waitFor()
    if (process.env.MARKIT_SCREENSHOT_DIR) await desktop.screenshot({ path: process.env.MARKIT_SCREENSHOT_DIR + '/markit-desktop.png' })
    await desktop.getByRole('button', { name: new RegExp(created) }).click()
    const editor = desktop.getByRole('complementary', { name: 'Редактор задачи' })
    await editor.getByLabel('Описание Markdown').fill('Проверка с двух устройств')
    await editor.getByRole('button', { name: 'Завтра', exact: true }).click()
    await editor.locator('header').getByRole('button', { name: 'Сохранить задачу', exact: true }).click()
    await desktop.getByRole('status').filter({ hasText: 'Задача сохранена' }).waitFor()
    await editor.getByRole('button', { name: 'Закрыть задачу' }).click()
    await desktop.getByRole('button', { name: 'Завтра', exact: true }).click()
    await desktop.getByRole('button', { name: new RegExp(created) }).waitFor()
    const desktopRow = desktop.locator('.task-row').filter({ hasText: created })
    assert.equal(await desktopRow.getByRole('button', { name: 'Выполнить', exact: true }).getAttribute('aria-pressed'), 'false')
    await desktopRow.getByRole('button', { name: 'Действия с задачей', exact: true }).click()
    const menu = desktop.getByRole('region', { name: 'Действия с задачей', exact: true })
    assert.equal(await menu.getByRole('button').last().innerText(), 'В корзину')
    await desktop.keyboard.press('Escape')

    await signIn(mobile)
    const bottom = mobile.getByRole('navigation', { name: 'Быстрая навигация' })
    assert.deepEqual(await bottom.getByRole('button').allTextContents().then(labels => labels.map(label => label.trim())), ['Сегодня', 'Завтра', 'Входящие'])
    await mobile.getByRole('navigation', { name: 'Быстрая навигация' }).getByRole('button', { name: 'Завтра' }).click()
    await mobile.getByRole('button', { name: new RegExp(created) }).click()
    assert.equal(await mobile.getByLabel('Описание Markdown').inputValue(), 'Проверка с двух устройств')
    assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    if (process.env.MARKIT_SCREENSHOT_DIR) await mobile.screenshot({ path: process.env.MARKIT_SCREENSHOT_DIR + '/markit-mobile.png' })
    const mobileEditor = mobile.getByRole('complementary', { name: 'Редактор задачи' })
    await mobileEditor.getByRole('button', { name: 'Закрыть задачу' }).click()
    const mobileRow = mobile.locator('.task-row').filter({ hasText: created })
    await mobileRow.getByRole('button', { name: 'Выполнить', exact: true }).click()
    await mobile.getByRole('status').filter({ hasText: 'Задача выполнена' }).waitFor()
    await mobile.getByRole('button', { name: 'Отменить', exact: true }).click()
    await mobileRow.getByRole('button', { name: 'Выполнить', exact: true }).waitFor()
    await mobile.getByRole('button', { name: new RegExp(created) }).click()
    await mobileEditor.getByRole('button', { name: 'Удалить задачу' }).click()
    await mobile.getByRole('status').filter({ hasText: 'Задача в корзине' }).waitFor()
    await mobile.getByRole('button', { name: 'Отменить', exact: true }).click()
    await mobile.getByRole('button', { name: new RegExp(created) }).waitFor()
    await desktop.reload()
    await desktop.getByRole('button', { name: new RegExp(created) }).waitFor()

    const child = 'Без даты ' + Date.now()
    await desktopRow.locator('.task-content').click()
    await editor.getByLabel('Новая подзадача').fill(child)
    await editor.getByLabel('Новая подзадача').press('Enter')
    await editor.getByText(child, { exact: true }).waitFor()
    await editor.getByRole('button', { name: 'Закрыть задачу' }).click()
    for (const page of [desktop, mobile]) {
      if (page === mobile) await page.reload()
      const row = page.locator('.task-row').filter({ hasText: created })
      const nested = page.locator('.task-row').filter({ hasText: child })
      await row.getByLabel('Развернуть подзадачи').waitFor()
      await row.locator('.task-content').click()
      await nested.waitFor()
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
      await row.getByLabel('Свернуть подзадачи').click()
      await nested.waitFor({ state: 'hidden' })
      await row.getByLabel('Открыть задачу').click()
      await page.getByLabel('Закрыть задачу').click()
    }

    const category = `Категория ${created}`
    const list = `Список ${created}`
    const groupEditor = desktop.getByRole('dialog', { name: 'Редактор категории или списка' })
    async function saveEmblem(name) {
      await groupEditor.getByLabel('Название', { exact: true }).fill(name)
      await groupEditor.getByRole('button', { name: 'Выбрать иконку' }).click()
      await groupEditor.getByLabel('Найти иконку').fill('Анонимные Наркоманы')
      await groupEditor.getByRole('button', { name: 'Анонимные Наркоманы', exact: true }).click()
      await groupEditor.getByRole('button', { name: 'Сохранить', exact: true }).click()
      await groupEditor.waitFor({ state: 'hidden' })
    }
    const groupButton = name => desktop.getByRole('button', { name: new RegExp(`^${name}\\s*0$`) })
    await desktop.getByRole('button', { name: 'Новая категория', exact: true }).click()
    await saveEmblem(category)
    await groupButton(category).click()
    await desktop.getByRole('button', { name: 'Список', exact: true }).click()
    await saveEmblem(list)
    await desktop.reload()
    for (const name of [category, list]) {
      const icon = groupButton(name).locator('svg')
      assert.equal(await icon.locator('circle').getAttribute('r'), '10')
      assert.equal(await icon.locator('path').getAttribute('d'), 'M12 2 22 12 12 22 2 12Z')
    }
    assert.deepEqual(errors, [])
    console.log('Desktop/mobile Chrome: save, completion, menu order, delete, undo and folder icons passed')
  } finally {
    await browser.close()
  }
})().catch(error => { console.error(error); process.exitCode = 1 })
