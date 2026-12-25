import { afterEach, expect, test, vi } from 'vitest'
import { insideApp, intentTo } from '../src/inapp'

const on = (userAgent: string, more: object = {}, standalone = false) => {
  vi.stubGlobal('navigator', { userAgent, maxTouchPoints: 5, ...more })
  vi.stubGlobal('matchMedia', () => ({ matches: standalone }))
}
afterEach(() => { vi.unstubAllGlobals() })

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)'
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 7 Build/UQ1A.240205.002; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/124.0.6367.82 Mobile Safari/537.36'

test.each([
  ['Instagram', 'iphone', `${IPHONE} Mobile/21F79 Instagram 331.0.3.29.90 (iPhone14,5; iOS 17_5; he_IL; he; scale=3.00; 1170x2532; 600000000)`],
  ['Instagram', 'android', `${ANDROID} Instagram 331.0.0.37.90 Android (34/14; 420dpi; 1080x2209; Google; Pixel 7; panther; he_IL; 600000000)`],
  ['Facebook', 'iphone', `${IPHONE} Mobile/21F79 [FBAN/FBIOS;FBAV/463.0.0.36.103;FBBV/600000000;FBDV/iPhone14,5;FBMD/iPhone;FBSN/iOS;FBSV/17.5;FBSS/3;FBCR/;FBID/phone;FBLC/he_IL;FBOP/5]`],
  ['Facebook', 'android', `${ANDROID} [FB_IAB/FB4A;FBAV/463.0.0.36.103;]`],
  ['Messenger', 'iphone', `${IPHONE} Mobile/21F79 [FBAN/MessengerForiOS;FBAV/458.0.0.31.109;FBDV/iPhone14,5]`],
  ['Messenger', 'android', `${ANDROID} [FB_IAB/Orca-Android;FBAV/458.0.0.31.109;]`],
  ['TikTok', 'iphone', `${IPHONE} Mobile/21F79 musical_ly_34.5.0 JsSdk/2.0 NetType/WIFI Channel/App Store ByteLocale/he Region/IL BytedanceWebview/d8a21c6`],
  ['TikTok', 'android', `${ANDROID} trill_340503 JsSdk/1.0 NetType/WIFI AppName/musical_ly app_version/34.5.3 ByteLocale/he BytedanceWebview/d8a21c6`]
])('inside %s on %s', (_, phone, agent) => {
  on(agent)
  expect(insideApp()).toBe(phone)
})

test('inside Instagram on an iPad that calls itself a Mac', () => {
  on('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 331.0.3.29.90')
  expect(insideApp()).toBe('iphone')
})

test.each([
  ['Safari on an iPhone', `${IPHONE} Version/17.5 Mobile/15E148 Safari/604.1`],
  ['Chrome on an iPhone', `${IPHONE} CriOS/124.0.6367.88 Mobile/15E148 Safari/604.1`],
  ['the installed app on an iPhone', `${IPHONE} Mobile/15E148`],
  ['Chrome on Android', 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36'],
  ['Samsung\'s browser', 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/24.0 Chrome/117.0.0.0 Mobile Safari/537.36'],
  ['Safari on a Mac', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15'],
  ['Chrome on Windows', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36']
])('%s is not', (_, agent) => {
  on(agent)
  expect(insideApp()).toBeNull()
})

test('nor is an app on the home screen, whatever it says', () => {
  on(`${ANDROID} Instagram 331.0.0.37.90 Android`, {}, true)
  expect(insideApp()).toBeNull()
})

test('the link for Android opens the same address in Chrome', () => {
  expect(intentTo('https://app.example/?join=ABCD2345'))
    .toBe('intent://app.example/?join=ABCD2345#Intent;scheme=https;package=com.android.chrome;end')
})
