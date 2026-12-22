import { expect, test } from '@playwright/test'

test('a toast raised from an open dialog is shown and announced inside it', async ({ page }) => {
  await page.goto('/test/e2e/harness/toast.html')
  await page.getByRole('button', { name: 'פתיחה' }).click()
  // The live region is there before the message, so that the message is announced.
  const region = page.locator('dialog[open] [role=status]')
  await expect(region).toBeAttached({ timeout: 2000 })
  await page.getByRole('button', { name: 'שגיאה' }).click()
  await expect(region).toHaveText('משהו השתבש')
  await expect(region.locator('.toast')).toBeInViewport()

  // Once the dialog closes, the page's own region has it.
  await page.getByRole('button', { name: 'סגירה' }).click()
  await expect(page.locator('#app > [role=status]')).toHaveText('משהו השתבש')
})
