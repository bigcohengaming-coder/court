// The browser inside another app, where links from its posts and profiles open. It cannot install the
// app or show notifications, and Google refuses to sign anybody in there.
import { isInstalled, isIOS } from './device'

// Facebook and Messenger write the same marks. TikTok's name differs by country.
const APPS = /\bInstagram\b|\bFB(AN|AV|_IAB)\b|\bMessenger|musical_ly|\btrill_|TikTok|BytedanceWebview/i

/** Which phone it is, inside such an app. Null in a browser of its own, and in the installed app. */
export function insideApp(): 'iphone' | 'android' | null {
  const { userAgent } = navigator
  if (!APPS.test(userAgent) || isInstalled()) return null
  return isIOS() ? 'iphone' : /Android/.test(userAgent) ? 'android' : null
}

/** On Android, a link out of there: the same address, in Chrome. */
export function intentTo(address: string) {
  const { protocol, host, pathname, search } = new URL(address)
  return `intent://${host}${pathname}${search}#Intent;scheme=${protocol.slice(0, -1)};package=com.android.chrome;end`
}

/** The join code in the link that opened the app. */
export const linkCode = () => new URLSearchParams(location.search).get('join')?.trim().toUpperCase() ?? ''

/** The app's address with the join code, and without what the other app has added to it. */
export function cleanLink() {
  const code = linkCode()
  return `${location.origin}/${code && `?join=${encodeURIComponent(code)}`}`
}

const LEFT = 'hc.outside'

/** Goes there by itself, once a visit. Not where that cannot be noted: whoever came back would be sent
 * off again and again. `free`: whether the person may be moved, asked at the moment of going. */
export function leaveOnce(free: () => boolean) {
  const go = () => {
    if (!free()) return
    try {
      if (sessionStorage.getItem(LEFT)) return
      sessionStorage.setItem(LEFT, '1')
      if (!sessionStorage.getItem(LEFT)) return
    } catch {
      return
    }
    location.assign(intentTo(cleanLink()))
  }
  // Once all of it has arrived: going cuts off whatever is still loading, and the page may stay.
  if (document.readyState === 'complete') go()
  else addEventListener('load', go, { once: true })
}
