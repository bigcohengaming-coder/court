import { expect, test } from '@playwright/test'

test('the app loads in Hebrew, right to left, with no console errors', async ({ page }) => {
  const errors: string[] = []
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
  page.on('pageerror', e => errors.push(e.message))

  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'ברוכים הבאים' })).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('lang', 'he')
  await expect(page.locator('html')).toHaveCSS('direction', 'rtl')
  expect(errors).toEqual([])
})
