import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Plugin } from 'vite'
import { loadEnv } from 'vite'
import { defineConfig } from 'vitest/config'
import preact from '@preact/preset-vite'

/** Puts the version and the files to keep into sw.js. A build must not go out without them. */
export function fillWorker(source: string, version: string, shell: string[]) {
  const fill = (text: string, placeholder: string, line: string) => {
    if (!text.includes(placeholder)) throw new Error(`sw.js has no ${placeholder}`)
    return text.replace(placeholder, line)
  }
  return fill(fill(source, "const VERSION = 'dev'", `const VERSION = '${version}'`),
    "const SHELL = ['/']", `const SHELL = ${JSON.stringify(shell)}`)
}

/** A deploy without them would publish an app that only says it is not connected. Render sets RENDER
 * while building; local builds and tests may go without. */
export function requireConfig(env: Record<string, string | undefined>) {
  const missing = ['VITE_SUPABASE_URL', 'VITE_SUPABASE_PUBLISHABLE_KEY'].filter(name => !env[name])
  if (env.RENDER && missing.length) {
    throw new Error(`Cannot deploy without ${missing.join(' and ')}. Set them in the Render service's Environment.`)
  }
}

function deployConfig(): Plugin {
  return {
    name: 'deploy-config',
    apply: 'build',
    config(config, { mode }) {
      requireConfig({ ...loadEnv(mode, config.root ?? process.cwd()), RENDER: process.env.RENDER })
    }
  }
}

/** Writes into the built sw.js what to keep for offline, and a version that follows its content. */
function shellForWorker(): Plugin {
  let outDir = ''
  let built: string[] = []
  return {
    name: 'shell-for-worker',
    apply: 'build',
    configResolved(c) { outDir = resolve(c.root, c.build.outDir) },
    writeBundle(_, bundle) {
      // Of the fonts, only the letters this app is written in.
      built = Object.keys(bundle).filter(f => /\.(js|css)$|-(hebrew|latin)-wght-.*\.woff2$/.test(f))
    },
    // Only now are the files of public/ sure to be there.
    closeBundle() {
      const files = ['index.html', 'privacy.html', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png',
        'icons/icon-512.png', 'icons/apple-touch-icon.png', ...built]
      const source = readFileSync(resolve(outDir, 'sw.js'), 'utf8')
      const hash = createHash('sha256').update(source)
      for (const f of files) hash.update(f).update(readFileSync(resolve(outDir, f)))
      const shell = files.map(f => (f === 'index.html' ? '/' : `/${f}`))
      writeFileSync(resolve(outDir, 'sw.js'), fillWorker(source, hash.digest('hex').slice(0, 12), shell))
    }
  }
}

export default defineConfig({
  plugins: [preact(), deployConfig(), shellForWorker()],
  test: {
    include: ['test/**/*.test.ts'],
    globalSetup: ['test/cluster.ts'],
    testTimeout: 20000,
    hookTimeout: 60000
  }
})
