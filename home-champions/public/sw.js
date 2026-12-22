// Keeps the app's own files, so that it opens offline. Data is never kept: requests to
// Supabase and RPCs pass straight through.
// The build fills in these two (vite.config.ts).
const VERSION = 'dev'
const SHELL = ['/']

const CACHE = `hc-shell-${VERSION}`
// Servers send "Vary: Origin", and the page asks for its scripts with one.
const kept = async path => (await caches.open(CACHE)).match(path, { ignoreVary: true })

// How long a kept file waits for the network.
const PATIENCE = 3000

/** The network's answer if it is good and quick, else the kept file, else whatever the network does. */
async function networkFirst(request, path) {
  const network = fetch(request)
  const answer = await Promise.race([
    network.catch(() => null),
    new Promise(resolve => setTimeout(resolve, PATIENCE))
  ])
  // A redirect of a navigation arrives as "opaqueredirect", for the browser to follow.
  if (answer && (answer.ok || answer.type === 'opaqueredirect')) return answer
  return (await kept(path)) ?? network
}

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

  // Network first. A page from the network is not kept: the cached one must match the cached files.
  if (request.mode === 'navigate') {
    event.respondWith(networkFirst(request, '/'))
  } else if (SHELL.includes(url.pathname)) {
    // A file under /assets/ has its content's hash in its name, so it never changes.
    event.respondWith(url.pathname.startsWith('/assets/')
      ? kept(url.pathname).then(hit => hit ?? fetch(request))
      : networkFirst(request, url.pathname))
  }
})
