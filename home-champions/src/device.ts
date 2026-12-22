// What kind of phone this is, for the few places where it matters.

export function isIOS() {
  const { userAgent, maxTouchPoints } = navigator
  // An iPad says it is a Mac, but Macs have no touch screen.
  return /iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1)
}

/** Opened from the home screen, not in the browser. */
export const isInstalled = () => matchMedia('(display-mode: standalone)').matches ||
  (navigator as { standalone?: boolean }).standalone === true
