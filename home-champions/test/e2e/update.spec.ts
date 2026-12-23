// A new version of the built app, which is the only one with a service worker.
import { readFileSync, writeFileSync } from 'node:fs'
import type { Server } from 'node:http'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { build, preview } from 'vite'

test('a phone that comes back to the app moves to the new version, but not over a form', async ({ page }, { project }) => {
  test.skip(project.name !== 'pixel')
  test.setTimeout(90_000)
  const root = join(import.meta.dirname, '../..')
  const outDir = join(root, 'test-results/built-update')
  process.env.VITE_SUPABASE_URL = 'http://127.0.0.1:9'
  process.env.VITE_SUPABASE_PUBLISHABLE_KEY = 'test'
  await build({ root, logLevel: 'warn', build: { outDir, emptyOutDir: true } })
  const server = await preview({ root, logLevel: 'warn', build: { outDir }, preview: { host: '127.0.0.1', port: 5177, strictPort: true } })
  try {
    await page.goto('http://127.0.0.1:5177/')
    await page.waitForFunction(() => navigator.serviceWorker.controller)
    const comeBack = () => page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')) })
    const sameLoad = () => page.evaluate(() => (window as any).sameLoad === true)
    await page.evaluate(() => {
      ;(window as any).sameLoad = true
      navigator.serviceWorker.addEventListener('controllerchange', () => { (window as any).updated = true })
    })
    await comeBack()
    await page.waitForTimeout(300)
    expect(await sameLoad()).toBe(true)

    const file = join(outDir, 'sw.js')
    writeFileSync(file, readFileSync(file, 'utf8').replace(/const VERSION = '\w+'/, "const VERSION = 'next'"))
    await page.getByRole('button', { name: 'יצירת משתמש חדש' }).click()
    await comeBack()
    await page.waitForFunction(() => (window as any).updated, undefined, { timeout: 10_000 })
    await page.getByLabel('השם שלך').fill('נועה')
    await comeBack()
    await page.waitForTimeout(300)
    expect(await sameLoad()).toBe(true)
    await expect(page.getByLabel('השם שלך')).toHaveValue('נועה')

    // Between the forms too, while what was typed waits for the last step.
    await page.route('**/functions/v1/account', route =>
      route.fulfill({ headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, json: { ok: true } }))
    await page.getByLabel('שם משתמש').fill('noa')
    await page.getByLabel('סיסמה').fill('password-123')
    await page.getByRole('button', { name: 'להמשיך' }).click()
    await expect(page.getByRole('button', { name: 'מצטרפים עם קוד' })).toBeVisible()
    await comeBack()
    await page.waitForTimeout(300)
    expect(await sameLoad()).toBe(true)
    await page.getByRole('button', { name: 'מצטרפים עם קוד' }).click()

    // Starting over from the first screen, which holds nothing.
    await page.evaluate(() => { history.replaceState(null, '') })
    await page.reload()
    await page.evaluate(() => { (window as any).sameLoad = true })
    await expect(page.getByRole('button', { name: 'יצירת משתמש חדש' })).toBeVisible()
    writeFileSync(file, readFileSync(file, 'utf8').replace(/const VERSION = '\w+'/, "const VERSION = 'later'"))
    await page.evaluate(() => {
      navigator.serviceWorker.addEventListener('controllerchange', () => { (window as any).updated = true })
    })
    await comeBack()
    await page.waitForFunction(() => (window as any).updated, undefined, { timeout: 10_000 })
    await comeBack()
    await expect.poll(() => sameLoad().catch(() => true)).toBe(false)
    await expect(page.getByRole('button', { name: 'יצירת משתמש חדש' })).toBeVisible()
  } finally {
    const http = server.httpServer as Server
    http.closeAllConnections()
    await new Promise(resolve => http.close(resolve))
  }
})
