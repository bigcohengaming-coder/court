// Keeps the app's own files, so that it opens offline. Data is never kept: requests to
// Supabase and RPCs pass straight through. Also shows push notifications and answers taps on them.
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
    // Every address is the app's, but for a page of its own (privacy.html).
    event.respondWith(networkFirst(request, SHELL.includes(url.pathname) ? url.pathname : '/'))
  } else if (SHELL.includes(url.pathname)) {
    // A file under /assets/ has its content's hash in its name, so it never changes.
    event.respondWith(url.pathname.startsWith('/assets/')
      ? kept(url.pathname).then(hit => hit ?? fetch(request))
      : networkFirst(request, url.pathname))
  }
})

// ------------------------------------------------------------------------- notifications

// Every push shows a notification, even one that cannot be read: a browser may take the
// permission away from a site that receives a push and shows nothing.
self.addEventListener('push', event => {
  let data = null
  try { data = event.data.json() } catch { /* shown with the app's name alone */ }
  event.waitUntil(self.registration.showNotification(data?.title || 'אלופי הבית', {
    body: data?.body, dir: 'rtl', lang: 'he', icon: '/icons/icon-192.png', tag: data?.tag,
    data: { url: data?.url || '/' }
  }))
})

/** A path of this app, else its start. A notification never leads anywhere else. */
function ownPath(url) {
  if (typeof url !== 'string' || !url.startsWith('/')) return '/'
  return new URL(url, location.origin).origin === location.origin ? url : '/'
}

async function openAt(url) {
  const [open] = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
  if (open) {
    try {
      // The app switches its tab by itself (src/main.tsx), without loading again.
      open.postMessage({ type: 'open', url })
      return await open.focus()
    } catch { /* a window that cannot be brought forward: open one */ }
  }
  await self.clients.openWindow(url)
}

self.addEventListener('notificationclick', event => {
  event.notification.close()
  event.waitUntil(openAt(ownPath(event.notification.data?.url)))
})
