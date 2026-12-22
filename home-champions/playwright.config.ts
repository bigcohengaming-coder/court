import { existsSync } from 'node:fs'
import { defineConfig, devices } from '@playwright/test'

// Ports of their own, so that the tests do not collide with `npm run dev:local`.
const web = 'http://127.0.0.1:5174'
// For tests that set data up through /test/sql and /test/reset.
process.env.HC_API_URL = 'http://127.0.0.1:8788'

// The machine's own Chromium, where there is one; elsewhere Playwright's.
const chromium = '/opt/pw-browsers/chromium'
const launchOptions = existsSync(chromium) ? { executablePath: chromium } : {}

export default defineConfig({
  testDir: 'test/e2e',
  // One database serves all the tests.
  workers: 1,
  use: {
    baseURL: web, locale: 'he-IL', timezoneId: 'Asia/Jerusalem', trace: 'off', launchOptions
  },
  projects: [
    // An iPhone's screen and touch, on Chromium.
    { name: 'iphone', use: { ...devices['iPhone 14'], defaultBrowserType: 'chromium' } },
    { name: 'pixel', use: { ...devices['Pixel 7'] } }
  ],
  webServer: {
    command: 'node test/dev-local.ts',
    url: web,
    env: { HC_API_PORT: '8788', HC_WEB_PORT: '5174' },
    reuseExistingServer: false,
    // Lets it stop its Postgres.
    gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 }
  }
})
