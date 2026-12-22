// The built app, which is the only one with a service worker.
import type { Server } from 'node:http'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { build, preview } from 'vite'

test('the built app is installable and reopens offline', async ({ page, context }, { project }) => {
  test.skip(project.name !== 'pixel')
  test.setTimeout(90_000)
  const root = join(import.meta.dirname, '../..')
  const outDir = join(root, 'test-results/built')
  // Signed out, the app asks nothing of Supabase, so an address that answers nothing will do.
  process.env.VITE_SUPABASE_URL = 'http://127.0.0.1:9'
  process.env.VITE_SUPABASE_PUBLISHABLE_KEY = 'test'
  await build({ root, logLevel: 'warn', build: { outDir, emptyOutDir: true } })
  const server = await preview({ root, logLevel: 'warn', build: { outDir }, preview: { host: '127.0.0.1', port: 5175, strictPort: true } })
  const url = 'http://127.0.0.1:5175/'
  const http = server.httpServer as Server
  const stop = () => new Promise(resolve => { http.closeAllConnections(); http.close(resolve) })
  try {
    await page.goto(url)
    const manifest = await (await page.request.get(url + 'manifest.webmanifest')).json()
    expect(manifest).toMatchObject({ name: 'אלופי הבית', lang: 'he', dir: 'rtl', display: 'standalone', start_url: '/', scope: '/' })
    expect(manifest.icons.map((i: any) => `${i.sizes} ${i.purpose ?? 'any'}`)).toEqual(['192x192 any', '512x512 any', '512x512 maskable'])
    for (const src of [...manifest.icons.map((i: any) => i.src), '/icons/apple-touch-icon.png'])
      expect((await page.request.get(new URL(src, url).href)).headers()['content-type']).toBe('image/png')

    await page.evaluate(async () => { await navigator.serviceWorker.ready })
    const cached = () => page.evaluate(async () => {
      const urls: string[] = []
      for (const name of await caches.keys()) for (const r of await (await caches.open(name)).keys()) urls.push(r.url)
      return urls
    })
    // Only the shell, from here.
    await page.evaluate(() => fetch('/rpc/get_state').then(r => r.text()))
    for (const u of await cached()) {
      expect(u.startsWith(url)).toBe(true)
      expect(u).not.toContain('/rpc/')
    }

    await stop()
    await context.setOffline(true)
    await page.goto(url + '?tab=board')
    await expect(page.getByRole('button', { name: 'מצטרפים לבית' })).toBeVisible()
    await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(234, 245, 240)')
    expect(await page.evaluate(() => document.fonts.ready.then(() => document.fonts.check('17px "Rubik Variable"', 'א')))).toBe(true)
  } finally {
    if (http.listening) await stop()
  }
})
