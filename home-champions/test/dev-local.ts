// `npm run dev:local`: the app on a local Postgres, with no Supabase project.
import { join } from 'node:path'
import { createServer } from 'vite'
import { startDevServer } from './dev-server.ts'

const server = await startDevServer({
  port: Number(process.env.HC_API_PORT ?? 8787),
  onMail: (email, code) => console.log(`The code for ${email}: ${code}`)
})
process.env.VITE_DEV_API = server.url
const vite = await createServer({
  root: join(import.meta.dirname, '..'),
  server: { host: '127.0.0.1', port: Number(process.env.HC_WEB_PORT ?? 5173), strictPort: true }
}).then(v => v.listen()).catch(async e => { await server.close(); throw e })
vite.printUrls()

// Vite exits on SIGTERM by itself, so Postgres is stopped on the way out, however that goes.
process.on('exit', () => server.stopPostgres())
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => process.exit(0))
