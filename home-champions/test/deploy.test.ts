import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { requireConfig } from '../vite.config'

const read = (file: string) => readFileSync(join(import.meta.dirname, '..', file), 'utf8')
const both = { VITE_SUPABASE_URL: 'https://x.supabase.co', VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_x' }

test('a deploy on Render without the two values fails and says which', () => {
  expect(() => requireConfig({ RENDER: 'true' })).toThrow(/VITE_SUPABASE_URL.*VITE_SUPABASE_PUBLISHABLE_KEY/)
  expect(() => requireConfig({ RENDER: 'true', VITE_SUPABASE_URL: 'x' })).toThrow(/VITE_SUPABASE_PUBLISHABLE_KEY/)
  expect(() => requireConfig({ RENDER: 'true', ...both })).not.toThrow()
  // A local build or test needs neither.
  expect(() => requireConfig({})).not.toThrow()
})

test('the blueprint is a static site with the two public values and the right caching', () => {
  const yaml = read('render.yaml')
  expect(yaml).toContain('runtime: static')
  expect(yaml).toContain('rootDir: home-champions')
  expect(yaml).toContain('buildCommand: npm ci && npm run build')
  expect(yaml).toContain('staticPublishPath: ./dist')
  for (const name of Object.keys(both)) expect(yaml).toMatch(new RegExp(`key: ${name}\\n\\s+value: \\S+`))
  for (const path of ['/', '/index.html', '/sw.js', '/manifest.webmanifest', '/privacy.html'])
    expect(yaml).toContain(`path: ${path}\n        name: Cache-Control\n        value: no-cache\n`)
  expect(yaml).toMatch(/path: \/assets\/\*\n\s+name: Cache-Control\n\s+value: public, max-age=31536000, immutable/)
  // A missing file under /assets/ must stay missing, not turn into the page.
  expect(yaml).not.toMatch(/^\s+routes:/m)
  expect(yaml).not.toMatch(/sb_secret_|service_role/)
})

test('send-push checks its own secret, so the platform must not ask for a token', () => {
  expect(read('supabase/config.toml')).toContain('[functions.send-push]\nverify_jwt = false')
})

test('account is called by people who are not signed in yet, so the platform must not ask for a token', () => {
  expect(read('supabase/config.toml')).toContain('[functions.account]\nverify_jwt = false')
})

test('pg_net goes into the extensions schema, not into public', () => {
  expect(read('supabase/cron.sql')).toContain('create extension if not exists pg_net with schema extensions;')
})
