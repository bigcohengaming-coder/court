import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Plugin } from 'vite'
import { defineConfig } from 'vitest/config'
import preact from '@preact/preset-vite'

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
      const files = ['index.html', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png',
        'icons/icon-512.png', 'icons/apple-touch-icon.png', ...built]
      const source = readFileSync(resolve(outDir, 'sw.js'), 'utf8')
      const hash = createHash('sha256').update(source)
      for (const f of files) hash.update(f).update(readFileSync(resolve(outDir, f)))
      const shell = files.map(f => (f === 'index.html' ? '/' : `/${f}`))
      writeFileSync(resolve(outDir, 'sw.js'), source
        .replace("const VERSION = 'dev'", `const VERSION = '${hash.digest('hex').slice(0, 12)}'`)
        .replace("const SHELL = ['/']", `const SHELL = ${JSON.stringify(shell)}`))
    }
  }
}

export default defineConfig({
  plugins: [preact(), shellForWorker()],
  test: {
    include: ['test/**/*.test.ts'],
    globalSetup: ['test/cluster.ts'],
    testTimeout: 20000,
    hookTimeout: 60000
  }
})
