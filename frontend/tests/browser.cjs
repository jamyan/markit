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
    await desktop.getByLabel('Название новой задачи').fill(created)
    await desktop.getByLabel('Название новой задачи').press('Enter')
    await desktop.getByRole('button', { name: new RegExp(created) }).waitFor()
    if (process.env.MARKIT_SCREENSHOT_DIR) await desktop.screenshot({ path: process.env.MARKIT_SCREENSHOT_DIR + '/markit-desktop.png' })
    await desktop.getByRole('button', { name: new RegExp(created) }).click()
    const editor = desktop.getByRole('complementary', { name: 'Редактор задачи' })
    await editor.getByLabel('Описание Markdown').fill('Проверка с двух устройств')
    await editor.getByRole('button', { name: 'Завтра', exact: true }).click()
    await editor.getByRole('button', { name: 'Сохранить' }).click()
    await desktop.getByRole('status').filter({ hasText: 'Задача сохранена' }).waitFor()
    await editor.getByRole('button', { name: 'Закрыть задачу' }).click()
    await desktop.getByRole('button', { name: 'Завтра', exact: true }).click()
    await desktop.getByRole('button', { name: new RegExp(created) }).waitFor()

    await signIn(mobile)
    await mobile.getByRole('navigation', { name: 'Быстрая навигация' }).getByRole('button', { name: 'Завтра' }).click()
    await mobile.getByRole('button', { name: new RegExp(created) }).click()
    assert.equal(await mobile.getByLabel('Описание Markdown').inputValue(), 'Проверка с двух устройств')
    assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    if (process.env.MARKIT_SCREENSHOT_DIR) await mobile.screenshot({ path: process.env.MARKIT_SCREENSHOT_DIR + '/markit-mobile.png' })
    const mobileEditor = mobile.getByRole('complementary', { name: 'Редактор задачи' })
    await mobileEditor.getByRole('button', { name: 'Выполнить', exact: true }).click()
    await mobile.getByRole('status').filter({ hasText: 'Задача выполнена' }).waitFor()
    await mobile.getByRole('button', { name: 'Отменить', exact: true }).click()
    await mobileEditor.getByRole('button', { name: 'Выполнить', exact: true }).waitFor()
    await mobileEditor.getByRole('button', { name: 'Удалить задачу' }).click()
    await mobile.getByRole('status').filter({ hasText: 'Задача в корзине' }).waitFor()
    await mobile.getByRole('button', { name: 'Отменить', exact: true }).click()
    await mobile.getByRole('button', { name: new RegExp(created) }).waitFor()
    await desktop.reload()
    await desktop.getByRole('button', { name: new RegExp(created) }).waitFor()
    assert.deepEqual(errors, [])
    console.log('Desktop/mobile Chrome: sign-in, create, edit, cross-device read, completion, delete and undo passed')
  } finally {
    await browser.close()
  }
})().catch(error => { console.error(error); process.exitCode = 1 })
