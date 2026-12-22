// Keeps the app's own files, so that it opens offline. Data is never kept: requests to
// Supabase and RPCs pass straight through.
// The build fills in these two (vite.config.ts).
const VERSION = 'dev'
const SHELL = ['/']

const CACHE = `hc-shell-${VERSION}`
// Servers send "Vary: Origin", and the page asks for its scripts with one.
const kept = async path => (await caches.open(CACHE)).match(path, { ignoreVary: true })

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE)
    .then(cache => cache.addAll(SHELL.map(path => new Request(path, { cache: 'reload' }))))
    .then(() => self.skipWaiting()))
})

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys()
    .then(names => Promise.all(names.filter(n => n.startsWith('hc-shell-') && n !== CACHE).map(n => caches.delete(n))))
    .then(() => self.clients.claim()))
})

self.addEventListener('fetch', event => {
  const { request } = event
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== location.origin) return

  if (request.mode === 'navigate') {
    // Network first. The answer is not kept: the cached page must match the cached files.
    event.respondWith(fetch(request).catch(async () => (await kept('/')) ?? Response.error()))
  } else if (SHELL.includes(url.pathname)) {
    // A file under /assets/ has its content's hash in its name, so it never changes.
    event.respondWith(url.pathname.startsWith('/assets/')
      ? kept(url.pathname).then(hit => hit ?? fetch(request))
      : fetch(request).catch(async () => (await kept(url.pathname)) ?? Response.error()))
  }
})
