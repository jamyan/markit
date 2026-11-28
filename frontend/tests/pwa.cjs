const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')
const assert = require('node:assert/strict')

async function main() {
  const origin = process.env.MARKIT_TEST_URL || 'http://127.0.0.1:4183'
  const username = process.env.MARKIT_TEST_USERNAME
  const password = process.env.MARKIT_TEST_PASSWORD
  if (!username || !password) throw new Error('Set credentials for a disposable test account')
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, headless: true })
  try {
    const context = await browser.newContext()
    const page = await context.newPage()
    await page.goto(origin)
    await page.getByLabel('Логин', { exact: true }).fill(username)
    await page.getByLabel('Пароль', { exact: true }).fill(password)
    await page.getByRole('button', { name: 'Войти', exact: true }).click()
    await page.getByRole('heading', { name: 'Сегодня', level: 1 }).waitFor()
    const title = 'Проверка офлайн ' + Date.now()
    const input = page.getByLabel('Название новой задачи')
    await input.fill(title)
    await input.press('Enter')
    await page.getByRole('button', { name: new RegExp(title) }).waitFor()
    const manifest = await (await context.request.get(origin + '/manifest.webmanifest')).json()
    assert.equal(manifest.display, 'standalone')
    for (const icon of manifest.icons) {
      assert.ok((await context.request.get(new URL(icon.src, origin).href)).ok(), icon.src)
    }
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller))
    await page.waitForFunction(async () => {
      const request = indexedDB.open('mark-it')
      const database = await new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      try {
        const lookup = database.transaction('cache').objectStore('cache').get('state')
        return await new Promise(resolve => { lookup.onsuccess = () => resolve(Boolean(lookup.result?.tasks?.length)) })
      } finally {
        database.close()
      }
    })
    await context.setOffline(true)
    await page.reload()
    await page.getByRole('button', { name: new RegExp(title) }).waitFor()
    assert.equal(await page.getByLabel('Название новой задачи').count(), 0, 'Offline must prevent task creation')
    console.log('Production PWA: manifest and icons loaded, service worker controlled the page, offline reload showed the saved task')
  } finally {
    await browser.close()
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
