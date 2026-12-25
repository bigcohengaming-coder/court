// Finishing a chore with a photo, and a parent who looks at it before approving.
import { expect, test, type Locator, type Page } from '@playwright/test'
import { makeHome, signIn, toPart, unfold, type Person } from './home.ts'

type Home = Awaited<ReturnType<typeof makeHome>>

const region = (page: Page, name: string) => page.getByRole('region', { name, exact: true })
const card = (page: Page, name: string) => page.getByRole('article', { name, exact: true })
const dialog = (page: Page) => page.getByRole('dialog')
const cameraButton = (at: Locator) => at.getByRole('button', { name: 'בוצע, עם תמונה' })
const picture = (page: Page) => dialog(page).getByRole('img', { name: /תמונה/ })
const sendButton = (page: Page) => dialog(page).getByRole('button', { name: 'לשלוח' })
const look = (page: Page, name: string) => card(page, name).getByRole('button', { name: 'לראות' })
const settle = (page: Page) => page.waitForTimeout(700)
const refresh = (page: Page) => page.evaluate(() => { dispatchEvent(new Event('focus')) })
/** From here on the screen knows nothing new. */
const deaf = (page: Page) => page.route('**/rpc/get_state', r => r.abort('internetdisconnected'))

async function open(page: Page, who: Person, tab = 'board') {
  await signIn(page.context(), who)
  await page.goto(`/?tab=${tab}`)
  await expect(page.getByRole('navigation', { name: 'ניווט ראשי' })).toBeVisible()
  await settle(page)
}
async function taken(home: Home, name = 'קיפול כביסה', over: { needsPhoto?: boolean } = {}, kid = home.kids[0]) {
  const id = await home.addTask({ name, ...over })
  await kid.rpc('claim_task', { p_task_id: id })
  return id
}
const statusOf = async (home: Home, id: string) => (await home.sql('select status from public.tasks where id = $1', [id]))[0].status
const photos = (home: Home) => home.sql<{ task_id: string }>('select task_id from public.task_photos')

/** Pictures for a person to look at, when asked for. */
const shot = async (page: Page, name: string) => {
  if (process.env.HC_SHOTS) await page.screenshot({ path: `${process.env.HC_SHOTS}/${name}.png`, animations: 'disabled' })
}

// ------------------------------------------------------------------------- photos to send

/** A JPEG as a phone makes one: the left half red and the right half blue, or noise, which hardly shrinks. */
const draw = async (page: Page, width: number, height: number, noise = false) => Buffer.from(await page.evaluate(async ([w, h, noise]) => {
  const c = Object.assign(document.createElement('canvas'), { width: w, height: h })
  const g = c.getContext('2d')!
  if (noise) {
    const grain = new ImageData(256, 256)
    for (let y = 0; y < h; y += 256) for (let x = 0; x < w; x += 256) {
      crypto.getRandomValues(new Uint8Array(grain.data.buffer, 0, 65536))
      crypto.getRandomValues(new Uint8Array(grain.data.buffer, 65536, 65536))
      crypto.getRandomValues(new Uint8Array(grain.data.buffer, 131072, 65536))
      crypto.getRandomValues(new Uint8Array(grain.data.buffer, 196608, 65536))
      for (let i = 3; i < grain.data.length; i += 4) grain.data[i] = 255
      g.putImageData(grain, x, y)
    }
  } else {
    g.fillStyle = '#f00'
    g.fillRect(0, 0, w / 2, h)
    g.fillStyle = '#00f'
    g.fillRect(w / 2, 0, w / 2, h)
  }
  const blob = await new Promise<Blob>(resolve => c.toBlob(b => resolve(b!), 'image/jpeg', 0.95))
  return (await new Promise<string>(resolve => {
    const r = new FileReader()
    r.onload = () => resolve(r.result as string)
    r.readAsDataURL(blob)
  })).split(',')[1]
}, [width, height, noise] as const), 'base64')

/** Puts into it what a phone does: that it was held sideways, and where. */
function withExif(jpeg: Buffer) {
  const tiff = Buffer.alloc(96)
  tiff.write('MM\0*', 0, 'latin1')
  tiff.writeUInt32BE(8, 4)
  tiff.writeUInt16BE(2, 8)
  const entry = (at: number, tag: number, type: number, n: number) => { tiff.writeUInt16BE(tag, at); tiff.writeUInt16BE(type, at + 2); tiff.writeUInt32BE(n, at + 4) }
  entry(10, 0x0112, 3, 1)
  // To be turned a quarter clockwise.
  tiff.writeUInt16BE(6, 18)
  entry(22, 0x8825, 4, 1)
  tiff.writeUInt32BE(38, 30)
  // The GPS part: north, at 32 degrees, 5 minutes and 7 seconds.
  tiff.writeUInt16BE(2, 38)
  entry(40, 1, 2, 2)
  tiff.write('N\0', 48, 'latin1')
  entry(52, 2, 5, 3)
  tiff.writeUInt32BE(68, 60)
  ;[32, 1, 5, 1, 7, 1].forEach((n, i) => tiff.writeUInt32BE(n, 68 + i * 4))
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff])
  const head = Buffer.from([0xff, 0xe1, 0, 0])
  head.writeUInt16BE(body.length + 2, 2)
  return Buffer.concat([jpeg.subarray(0, 2), head, body, jpeg.subarray(2)])
}

type Shrunk = { code?: string; base64: string; width: number; height: number; corners: number[][] }
/** What the app makes of that file, and how it looks: its size, and the colours of its top left and bottom right. */
const shrink = (page: Page, file: Buffer) => page.evaluate(`(async () => {
  const { shrink } = await import('/src/photo.ts')
  const bytes = Uint8Array.from(atob('${file.toString('base64')}'), c => c.charCodeAt(0))
  let base64
  try { base64 = await shrink(new Blob([bytes])) } catch (e) { return { code: e.code ?? String(e) } }
  const i = new Image()
  i.src = 'data:image/jpeg;base64,' + base64
  await i.decode()
  const c = Object.assign(document.createElement('canvas'), { width: i.naturalWidth, height: i.naturalHeight })
  const g = c.getContext('2d')
  g.drawImage(i, 0, 0)
  const at = (x, y) => [...g.getImageData(x, y, 1, 1).data].slice(0, 3)
  return { base64, width: c.width, height: c.height, corners: [at(5, 5), at(c.width - 5, c.height - 5)] }
})()`) as Promise<Shrunk>

const near = (colour: number[], wanted: number[]) => colour.every((c, i) => Math.abs(c - wanted[i]) < 25)

test('a sideways photo from a phone comes out upright, small, and without the place where it was taken', async ({ page }) => {
  await page.goto('/')
  const file = withExif(await draw(page, 4032, 3024))
  expect(file.includes('Exif')).toBe(true)
  const { base64, width, height, corners } = await shrink(page, file)
  expect([width, height]).toEqual([960, 1280])
  expect(near(corners[0], [255, 0, 0]), `${corners[0]}`).toBe(true)
  expect(near(corners[1], [0, 0, 255]), `${corners[1]}`).toBe(true)
  const sent = Buffer.from(base64, 'base64')
  expect([...sent.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff])
  expect(sent.length).toBeLessThanOrEqual(250_000)
  expect(sent.includes('Exif')).toBe(false)
  // Nothing at all but the picture: that it is a JPEG, and how its colours are to be read.
  const notes: string[] = []
  for (let at = 2; sent[at + 1] !== 0xda; at += 2 + sent.readUInt16BE(at + 2))
    if (sent[at + 1] >= 0xe0) notes.push(sent.toString('latin1', at + 4, at + 4 + 11))
  expect(notes.every(n => /^(JFIF|ICC_PROFILE)/.test(n)), notes.join()).toBe(true)
})

test('a huge photo full of detail still gets small, and a small one is not enlarged', async ({ page }) => {
  test.setTimeout(60_000)
  await page.goto('/')
  const huge = await shrink(page, await draw(page, 6000, 4000, true))
  expect(Buffer.from(huge.base64, 'base64').length).toBeLessThanOrEqual(250_000)
  expect(Math.max(huge.width, huge.height)).toBeLessThanOrEqual(1280)
  expect(huge.width / huge.height).toBeCloseTo(1.5, 1)
  expect(await shrink(page, await draw(page, 300, 200))).toMatchObject({ width: 300, height: 200 })
})

test('what is not a photo is refused as one that cannot be read', async ({ page }) => {
  await page.goto('/')
  for (const file of [Buffer.from('not a photo'), Buffer.alloc(0), Buffer.from([0xff, 0xd8, 0xff, 0, 0])])
    expect(await shrink(page, file)).toEqual({ code: 'BAD_PHOTO' })
})

// ------------------------------------------------------------------------- the child

/** Presses, and takes that photo with the camera that opens. */
async function shoot(page: Page, button: Locator, file?: Buffer) {
  const buffer = file ?? withExif(await draw(page, 1600, 1200))
  const [camera] = await Promise.all([page.waitForEvent('filechooser'), button.click()])
  await camera.setFiles({ name: 'IMG_1.jpg', mimeType: 'image/jpeg', buffer })
}

test('a child finishes with a photo: sees it first, takes it again, and only then sends it', async ({ page, request }) => {
  const home = await makeHome(request)
  const id = await taken(home)
  await open(page, home.kids[0])
  const calls: string[] = []
  page.on('request', r => { if (r.url().includes('/rpc/')) calls.push(r.url().split('/rpc/')[1]) })
  const it = card(page, 'קיפול כביסה')
  await expect(it.getByRole('button', { name: 'בוצע!' })).toBeVisible()
  const input = page.locator('input[type=file]').first()
  await expect(input).toHaveAttribute('accept', 'image/*')
  await expect(input).toHaveAttribute('capture', 'environment')

  await shoot(page, cameraButton(it), await draw(page, 400, 300))
  await expect(picture(page)).toBeVisible()
  await expect(dialog(page)).toContainText('קיפול כביסה')
  await expect(dialog(page)).toContainText('רק ההורים רואים, והתמונה נמחקת אחרי האישור.')
  await expect(dialog(page)).toContainText('כדאי לצלם את המטלה, לא אנשים.')
  const first = await picture(page).getAttribute('src')
  await shoot(page, dialog(page).getByRole('button', { name: 'לצלם שוב' }), await draw(page, 300, 400))
  await expect(picture(page)).not.toHaveAttribute('src', first!)
  await expect(picture(page)).toBeVisible()
  expect(calls).not.toContain('submit_with_photo')
  expect(await statusOf(home, id)).toBe('claimed')

  const shown = (await picture(page).getAttribute('src'))!.split(',')[1]
  await sendButton(page).click()
  await expect(dialog(page)).toBeHidden()
  await expect(it).toContainText('מחכה לאישור הורה')
  await expect(cameraButton(it)).toHaveCount(0)
  expect(calls.filter(c => c === 'submit_with_photo')).toHaveLength(1)
  // What was seen is what was sent.
  expect(await home.owner.rpc('get_photo', { p_task_id: id })).toBe(shown)
  // It is not kept on the phone, nor left in the page.
  const left = await page.evaluate(async mark => {
    const kept = [JSON.stringify(localStorage), JSON.stringify(sessionStorage), document.documentElement.outerHTML,
      String((await caches.keys()).length), String((await indexedDB.databases()).length)]
    return { mark: kept.some(k => k.includes(mark)), caches: kept[3], databases: kept[4], files: [...document.querySelectorAll('input')].map(i => i.files?.length ?? 0) }
  }, shown.slice(-60))
  expect(left).toEqual({ mark: false, caches: '0', databases: '0', files: [0] })
})

test('the camera opens in the tap itself, as an iPhone asks', async ({ page, request }) => {
  const home = await makeHome(request)
  await taken(home)
  await open(page, home.kids[0])
  const inTap = (button: Locator) => button.evaluate((e: HTMLElement) => {
    let opened = 0
    const { click } = HTMLInputElement.prototype
    HTMLInputElement.prototype.click = function () { if (this.type === 'file') opened++ }
    e.click()
    HTMLInputElement.prototype.click = click
    return opened
  })
  expect(await inTap(cameraButton(card(page, 'קיפול כביסה')))).toBe(1)
  await shoot(page, cameraButton(card(page, 'קיפול כביסה')))
  await expect(picture(page)).toBeVisible()
  expect(await inTap(dialog(page).getByRole('button', { name: 'לצלם שוב' }))).toBe(1)
})

test('leaving the camera, or the photo, leaves the task as it was', async ({ page, request }) => {
  const home = await makeHome(request)
  const id = await taken(home)
  await open(page, home.kids[0])
  const button = cameraButton(card(page, 'קיפול כביסה'))
  await Promise.all([page.waitForEvent('filechooser'), button.click()])
  // A new version must not be loaded over an open camera (src/update.ts).
  await expect(page.locator('[data-open]')).toHaveCount(1)
  await page.locator('input[type=file]').first().evaluate(e => { e.dispatchEvent(new Event('cancel', { bubbles: true })) })
  await expect(page.locator('[data-open]')).toHaveCount(0)
  await expect(dialog(page)).toBeHidden()
  await shoot(page, button)
  await expect(picture(page)).toBeVisible()
  await dialog(page).getByRole('button', { name: 'חזרה' }).click()
  await expect(dialog(page)).toBeHidden()
  await expect(page.locator('img[src^="data:"], img[src^="blob:"]')).toHaveCount(0)
  // The page may also be gone when the camera closes.
  await page.reload()
  await expect(card(page, 'קיפול כביסה').getByRole('button', { name: 'בוצע!' })).toBeVisible()
  expect(await statusOf(home, id)).toBe('claimed')
})

test('a chore that needs a photo has one main button, the camera, from the moment a parent asks', async ({ page, request }) => {
  const home = await makeHome(request)
  await taken(home, 'א כביסה', { needsPhoto: true })
  await taken(home, 'ב כלים')
  await open(page, home.kids[0])
  const asked = card(page, 'א כביסה')
  await expect(asked.getByRole('button', { name: 'בוצע!' })).toHaveCount(0)
  await expect(cameraButton(asked)).toHaveClass(/button-go/)
  await expect(asked).toContainText('ההורים ביקשו תמונה')
  const other = card(page, 'ב כלים')
  await expect(other.getByRole('button', { name: 'בוצע!' })).toHaveClass(/button-go/)
  await expect(cameraButton(other)).toHaveClass(/button-plain/)

  // Asked for while the phone does not know: it is told, and then sees it.
  const { chores } = await home.owner.rpc('get_state')
  await deaf(page)
  await home.owner.rpc('save_chore', { p: { ...chores.find((c: any) => c.name === 'ב כלים'), needsPhoto: true } })
  await other.getByRole('button', { name: 'בוצע!' }).click()
  await expect(page.getByText('למטלה הזאת צריך לצרף תמונה.').first()).toBeVisible()
  await page.unroute('**/rpc/get_state')
  await refresh(page)
  await expect(other.getByRole('button', { name: 'בוצע!' })).toHaveCount(0)
  await settle(page)
  await shoot(page, cameraButton(other))
  await sendButton(page).click()
  await expect(other).toContainText('מחכה לאישור הורה')
})

test('a file that is no photo is said to be one, and another can be taken', async ({ page, request }, { project }) => {
  const home = await makeHome(request)
  await taken(home)
  await open(page, home.kids[0])
  await shoot(page, cameraButton(card(page, 'קיפול כביסה')), Buffer.from('not a photo'))
  await expect(dialog(page).getByRole('alert')).toHaveText('לא הצלחנו לקרוא את התמונה. נסו לצלם שוב.')
  await expect(dialog(page).getByRole('heading')).toHaveText('לא הצלחנו לקרוא את התמונה')
  await shot(page, `unreadable-${project.name}`)
  await expect(sendButton(page)).toHaveCount(0)
  await shoot(page, dialog(page).getByRole('button', { name: 'לצלם שוב' }))
  await expect(picture(page)).toBeVisible()
  await expect(dialog(page).getByRole('alert')).toHaveCount(0)
  await expect(dialog(page).getByRole('heading')).toHaveText('לשלוח את התמונה?')
  await sendButton(page).click()
  await expect(dialog(page)).toBeHidden()
})

test('with no connection the photo stays, to be sent again', async ({ page, request, context }) => {
  const home = await makeHome(request)
  const id = await taken(home)
  await open(page, home.kids[0])
  await shoot(page, cameraButton(card(page, 'קיפול כביסה')))
  await expect(picture(page)).toBeVisible()
  await context.setOffline(true)
  await sendButton(page).click()
  await expect(dialog(page).getByRole('alert')).toContainText('אין חיבור לאינטרנט')
  await expect(picture(page)).toBeVisible()
  await context.setOffline(false)
  await sendButton(page).click()
  await expect(dialog(page)).toBeHidden()
  expect(await photos(home)).toEqual([{ task_id: id }])
})

test('the photo cannot be left while it is being sent, so that a failure is seen', async ({ page, request }) => {
  const home = await makeHome(request)
  const id = await taken(home)
  await open(page, home.kids[0])
  await shoot(page, cameraButton(card(page, 'קיפול כביסה')))
  await expect(sendButton(page)).not.toHaveAttribute('aria-disabled', 'true')
  let fail = () => {}
  const failing = new Promise<void>(resolve => { fail = resolve })
  await page.route('**/rpc/submit_with_photo', async r => { await failing; await r.abort('internetdisconnected') }, { times: 1 })
  await sendButton(page).click()
  const back = dialog(page).getByRole('button', { name: 'חזרה' })
  await expect(back).toHaveAttribute('aria-disabled', 'true')
  await back.click({ force: true })
  // A browser lets the second one through, whatever the page says.
  for (let i = 0; i < 3; i++) await page.keyboard.press('Escape')
  await page.waitForTimeout(200)
  await expect(picture(page)).toBeVisible()
  fail()
  await expect(dialog(page).getByRole('alert')).toContainText('אין חיבור לאינטרנט')
  expect(await statusOf(home, id)).toBe('claimed')
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toBeHidden()
  await expect(page.locator('img[src^="data:"]')).toHaveCount(0)
})

test('a photo that is sent again, after all answers were lost, is said to be in', async ({ page, request }) => {
  const home = await makeHome(request)
  const id = await taken(home)
  await open(page, home.kids[0])
  await shoot(page, cameraButton(card(page, 'קיפול כביסה')))
  await expect(sendButton(page)).not.toHaveAttribute('aria-disabled', 'true')
  let sent = 0
  await page.route('**/rpc/get_state', r => sent > 1 ? r.continue() : r.abort('internetdisconnected'))
  await page.route('**/rpc/submit_with_photo', async r => {
    const response = await r.fetch()
    if (++sent > 1) return r.fulfill({ response })
    await r.abort('internetdisconnected')
  })
  await sendButton(page).click()
  await expect(dialog(page).getByRole('alert')).toContainText('אין חיבור לאינטרנט')
  await sendButton(page).click()
  await expect(dialog(page)).toBeHidden()
  await expect(page.getByText('התמונה כבר נשלחה').first()).toBeVisible()
  await expect(page.getByText('זה כבר השתנה').first()).toBeHidden()
  await expect(card(page, 'קיפול כביסה')).toContainText('מחכה לאישור הורה')
  expect(await photos(home)).toEqual([{ task_id: id }])
})

test('a camera that was closed without a word is forgotten with the next tap', async ({ page, request }) => {
  const home = await makeHome(request)
  await taken(home)
  await open(page, home.kids[0])
  // As in Safari before 16.4, which has no cancel event.
  await Promise.all([page.waitForEvent('filechooser'), cameraButton(card(page, 'קיפול כביסה')).click()])
  await expect(page.locator('[data-open]')).toHaveCount(1)
  await page.getByRole('heading', { name: 'הלוח', exact: true }).click()
  await expect(page.locator('[data-open]')).toHaveCount(0)
})

test('a lost answer closes the photo once the task is known to be waiting, and a double tap sends it once', async ({ page, request }) => {
  const home = await makeHome(request)
  const id = await taken(home)
  await open(page, home.kids[0])
  let sent = 0
  await page.route('**/rpc/submit_with_photo', async route => {
    sent++
    await route.fetch()
    await route.abort('internetdisconnected')
  })
  await shoot(page, cameraButton(card(page, 'קיפול כביסה')))
  await expect(picture(page)).toBeVisible()
  await expect(sendButton(page)).not.toHaveAttribute('aria-disabled', 'true')
  await sendButton(page).evaluate((e: HTMLElement) => { e.click(); e.click() })
  await expect(dialog(page)).toBeHidden()
  await expect(card(page, 'קיפול כביסה')).toContainText('מחכה לאישור הורה')
  // It is in, so nothing says that it is not.
  await expect(page.getByText('אין חיבור לאינטרנט. נסו שוב.')).toHaveCount(0)
  expect(sent).toBe(1)
  expect(await photos(home)).toEqual([{ task_id: id }])
})

test('the photo closes, and is dropped, when a parent takes the task back meanwhile', async ({ page, request }) => {
  const home = await makeHome(request)
  const id = await taken(home)
  await open(page, home.kids[0])
  const it = card(page, 'קיפול כביסה')
  await shoot(page, cameraButton(it))
  await expect(picture(page)).toBeVisible()
  await home.owner.rpc('return_task', { p_task_id: id })
  await expect(dialog(page)).toBeHidden()
  const why = page.getByText('המטלה כבר לא אצלך, אז התמונה לא נחוצה.').first()
  await expect(why).toBeVisible()
  await expect(page.locator('img[src^="data:"]')).toHaveCount(0)
  // Taken again, it starts from nothing.
  await home.kids[0].rpc('claim_task', { p_task_id: id })
  await expect(cameraButton(it)).toBeVisible()
  await settle(page)
  await expect(dialog(page)).toBeHidden()

  // The same while the camera is open.
  await expect(why).toBeHidden({ timeout: 8000 })
  const buffer = await draw(page, 400, 300)
  const [camera] = await Promise.all([page.waitForEvent('filechooser'), cameraButton(it).click()])
  await home.owner.rpc('return_task', { p_task_id: id })
  await expect(cameraButton(it)).toHaveCount(0)
  await camera.setFiles({ name: 'a.jpg', mimeType: 'image/jpeg', buffer })
  await expect(why).toBeVisible()
  await settle(page)
  await expect(dialog(page)).toBeHidden()
  await home.kids[0].rpc('claim_task', { p_task_id: id })
  await expect(cameraButton(it)).toBeVisible()
  await settle(page)
  await expect(dialog(page)).toBeHidden()
})

// ------------------------------------------------------------------------- the parent

/** Finished with a photo that is 400 by 300, or as it is told. */
async function pictured(page: Page, home: Home, name = 'קיפול כביסה', kid = home.kids[0], [w, h] = [400, 300]) {
  const id = await taken(home, name, {}, kid)
  if (page.url() === 'about:blank') await page.goto('/')
  await kid.rpc('submit_with_photo', { p_task_id: id, p_photo: (await draw(page, w, h)).toString('base64') })
  return id
}

test('a parent looks at the photo, and approves from there', async ({ page, request }) => {
  const home = await makeHome(request)
  const id = await pictured(page, home)
  const plain = await taken(home, 'שולחן')
  await home.kids[0].rpc('submit_task', { p_task_id: plain })
  await open(page, home.owner, 'parents')
  await expect(look(page, 'שולחן')).toHaveCount(0)
  await look(page, 'קיפול כביסה').click()
  await expect(picture(page)).toBeVisible()
  await expect(dialog(page)).toContainText('קיפול כביסה')
  await expect(dialog(page)).toContainText('נועה')
  expect(await picture(page).evaluate((e: HTMLImageElement) => [e.naturalWidth, e.naturalHeight])).toEqual([400, 300])
  await settle(page)
  await dialog(page).getByRole('button', { name: 'לאשר' }).click()
  await expect(dialog(page)).toBeHidden()
  await expect(page.locator('.undo-bar')).toContainText('אושר: קיפול כביסה')
  expect(await statusOf(home, id)).toBe('done')
  expect(await photos(home)).toEqual([])
  await expect(page.locator('img[src^="data:"]')).toHaveCount(0)
})

test('or sends it back from there, with a word', async ({ page, request }) => {
  const home = await makeHome(request)
  const id = await pictured(page, home)
  await open(page, home.owner, 'parents')
  await look(page, 'קיפול כביסה').click()
  await expect(picture(page)).toBeVisible()
  await settle(page)
  await dialog(page).getByRole('button', { name: 'לדחות' }).click()
  await expect(picture(page)).toHaveCount(0)
  await dialog(page).getByLabel('מה חסר? (לא חובה)').fill('גם הגרביים')
  await dialog(page).getByRole('button', { name: 'להחזיר' }).click()
  await expect(dialog(page)).toBeHidden()
  expect(await statusOf(home, id)).toBe('claimed')
  expect(await photos(home)).toEqual([])
})

test('a second tap on the button that opens the photo answers nothing', async ({ page, request }) => {
  const home = await makeHome(request)
  const id = await pictured(page, home)
  await open(page, home.owner, 'parents')
  await look(page, 'קיפול כביסה').click()
  // Wherever they are, at the first moment that they are there.
  const approve = dialog(page).getByRole('button', { name: 'לאשר' })
  await approve.evaluate((e: HTMLElement) => e.click())
  await page.waitForTimeout(300)
  expect(await statusOf(home, id)).toBe('submitted')
  await expect(picture(page)).toBeVisible()
})

test('approve all says how many have a photo', async ({ page, request }) => {
  const home = await makeHome(request)
  for (const name of ['א', 'ב']) await home.kids[0].rpc('submit_task', { p_task_id: await taken(home, name) })
  await open(page, home.owner, 'parents')
  const box = region(page, 'מחכה לכם').getByRole('group', { name: 'כל המטלות שהסתיימו' })
  await expect(box).toContainText('2 מטלות')
  await expect(box).not.toContainText('תמונה')
  await pictured(page, home, 'ג')
  await expect(box).toContainText('אחת מהן עם תמונה')
  await pictured(page, home, 'ד')
  await expect(box).toContainText('2 מהן עם תמונה')
  await home.owner.rpc('approve_tasks', { p_task_ids: (await home.sql(`select id from public.tasks where name in ('א', 'ב')`)).map(t => t.id) })
  await expect(box).toContainText('כולן עם תמונה')
})

test('a photo that was replaced while the phone slept is not approved for the old one', async ({ page, request }) => {
  const home = await makeHome(request)
  const [kid] = home.kids
  const id = await pictured(page, home)
  const second = (await draw(page, 300, 300)).toString('base64')
  await open(page, home.owner, 'parents')
  await look(page, 'קיפול כביסה').click()
  await expect(picture(page)).toBeVisible()
  await settle(page)
  const size = () => picture(page).evaluate((e: HTMLImageElement) => e.naturalWidth)
  await deaf(page)
  await home.owner.rpc('reject_task', { p_task_id: id, p_note: '' })
  await kid.rpc('submit_with_photo', { p_task_id: id, p_photo: second })
  // The phone does not know yet.
  expect(await size()).toBe(400)
  await dialog(page).getByRole('button', { name: 'לאשר' }).click()
  await expect(page.getByText('זה כבר השתנה').first()).toBeVisible()
  expect(await statusOf(home, id)).toBe('submitted')
  // Now it does, and in one step.
  await page.unroute('**/rpc/get_state')
  await refresh(page)
  await expect.poll(async () => await picture(page).count() ? size() : 0).toBe(300)
  await settle(page)
  await dialog(page).getByRole('button', { name: 'לאשר' }).click()
  await expect(dialog(page)).toBeHidden()
  expect(await statusOf(home, id)).toBe('done')
})

test('a photo that was asked for and waited too long is said to be gone', async ({ page, request }, { project }) => {
  const home = await makeHome(request)
  const ids = []
  for (const name of ['ישנה', 'חדשה']) {
    ids.push(await taken(home, name))
    await home.kids[0].rpc('submit_task', { p_task_id: ids.at(-1) })
  }
  await home.sql('update public.chores set needs_photo = true')
  await home.sql(`update public.tasks set submitted_at = now() - interval '14 days 1 hour' where id = $1`, [ids[0]])
  await open(page, home.owner, 'parents')
  await expect(card(page, 'ישנה')).toContainText('התמונה כבר נמחקה')
  await shot(page, `gone-${project.name}`)
  // Finished before the photo was asked for: there never was one.
  await expect(card(page, 'חדשה')).not.toContainText('נמחקה')
})

test('the photo closes when another parent answers', async ({ page, request }) => {
  const home = await makeHome(request)
  const id = await pictured(page, home)
  await open(page, home.owner, 'parents')
  await look(page, 'קיפול כביסה').click()
  await expect(picture(page)).toBeVisible()
  await home.owner.rpc('approve_task', { p_task_id: id })
  await expect(dialog(page)).toBeHidden()
  await expect(page.locator('img[src^="data:"]')).toHaveCount(0)
})

test('the photo closes when the area locks, and does not come back with the PIN', async ({ page, request }) => {
  const home = await makeHome(request)
  await pictured(page, home)
  await open(page, home.owner, 'parents')
  await look(page, 'קיפול כביסה').click()
  await expect(picture(page)).toBeVisible()
  await home.sql(`update public.parent_sessions set expires_at = now() - interval '1 second'`)
  await refresh(page)
  await expect(page.getByLabel('קוד סודי להורים')).toBeVisible()
  await expect(dialog(page)).toBeHidden()
  await expect(page.locator('img[src^="data:"]')).toHaveCount(0)
  await page.getByLabel('קוד סודי להורים').fill('1234')
  await page.getByRole('button', { name: 'לפתוח' }).click()
  await expect(look(page, 'קיפול כביסה')).toBeVisible()
  await settle(page)
  await expect(dialog(page)).toBeHidden()

  // Locked by the server before the screen knows of it.
  await home.sql(`update public.parent_sessions set expires_at = now() - interval '1 second'`)
  await look(page, 'קיפול כביסה').click()
  await expect(page.getByLabel('קוד סודי להורים')).toBeVisible()
  await expect(dialog(page)).toBeHidden()
})

test('a photo that did not arrive can be asked for again', async ({ page, request }) => {
  const home = await makeHome(request)
  await pictured(page, home)
  await open(page, home.owner, 'parents')
  await page.route('**/rpc/get_photo', r => r.abort('internetdisconnected'), { times: 1 })
  await look(page, 'קיפול כביסה').click()
  await expect(dialog(page).getByRole('alert')).toContainText('אין חיבור לאינטרנט')
  await expect(dialog(page).getByRole('button', { name: 'לאשר' })).toHaveCount(0)
  await dialog(page).getByRole('button', { name: 'לנסות שוב' }).click()
  await expect(picture(page)).toBeVisible()
  await dialog(page).getByRole('button', { name: 'חזרה' }).click()
  await expect(dialog(page)).toBeHidden()
  // Opened, closed and opened again before the first answer has come.
  await page.route('**/rpc/get_photo', async r => { await new Promise(f => setTimeout(f, 800)); await r.continue() })
  await look(page, 'קיפול כביסה').click()
  await dialog(page).getByRole('button', { name: 'חזרה' }).click()
  await look(page, 'קיפול כביסה').click()
  await expect(picture(page)).toBeVisible()
})

test('a parent asks for a photo in the chore\'s form, and it stays asked for', async ({ page, request }) => {
  const home = await makeHome(request)
  await home.addTask({ name: 'קיפול כביסה' })
  await open(page, home.owner, 'parents')
  await toPart(page, 'מטלות')
  const entry = card(page, 'קיפול כביסה')
  await expect(entry).not.toContainText('עם תמונה')
  const edit = async () => (await unfold(entry)).getByRole('button', { name: 'עריכה' }).click()
  const tick = dialog(page).getByRole('checkbox', { name: /לבקש תמונה/ })
  const save = dialog(page).getByRole('button', { name: 'לשמור' })
  await edit()
  await expect(tick).not.toBeChecked()
  await tick.check()
  await save.click()
  await expect(entry).toContainText('עם תמונה')
  await edit()
  await expect(tick).toBeChecked()
  await dialog(page).getByLabel('שם המטלה').fill('קיפול כביסה')
  await save.click()
  await expect(dialog(page)).toBeHidden()
  expect(await home.sql('select needs_photo from public.chores')).toEqual([{ needs_photo: true }])
})

// ------------------------------------------------------------------------- the version before, every size

test('a state that was kept before there were photos opens', async ({ page, request }) => {
  const home = await makeHome(request)
  await taken(home)
  await pictured(page, home, 'שולחן')
  await page.route('**/rpc/**', r => r.abort('internetdisconnected'))
  const errors: string[] = []
  page.on('pageerror', e => errors.push(e.message))
  for (const [who, tab] of [[home.kids[0], 'board'], [home.owner, 'parents']] as const) {
    const state = await who.rpc('get_state')
    for (const t of state.tasks) { delete t.hasPhoto; delete t.needsPhoto }
    for (const c of state.chores ?? []) delete c.needsPhoto
    if (state.me.parentSecondsLeft) state.me.receivedAt = Date.now()
    await page.evaluate(([user, state]) => {
      localStorage.setItem('hc.devUser', JSON.stringify({ id: user }))
      localStorage.setItem('hc.state.v3', JSON.stringify({ user, state }))
    }, [who.userId, state] as const)
    await page.goto(`/?tab=${tab}`)
    await expect(card(page, 'שולחן')).toBeVisible()
    if (tab === 'board') await expect(card(page, 'קיפול כביסה').getByRole('button', { name: 'בוצע!' })).toBeVisible()
    else {
      await toPart(page, 'מטלות')
      await (await unfold(card(page, 'קיפול כביסה'))).getByRole('button', { name: 'עריכה' }).click()
      await expect(dialog(page).getByRole('checkbox', { name: /לבקש תמונה/ })).not.toBeChecked()
    }
  }
  expect(errors).toEqual([])
})

test('nothing sticks out or is too small, also with letters twice as large', async ({ page, request }, { project }) => {
  test.setTimeout(120_000)
  const home = await makeHome(request, ['אביגיל-שושנה בת-ציון', 'איתי'])
  const [a, b] = home.kids
  const long = 'קיפול וסידור כל הכביסה של כל המשפחה'
  await page.goto('/')
  const pretty = process.env.HC_PHOTO ? Buffer.from(process.env.HC_PHOTO, 'base64') : await draw(page, 900, 1200)
  const post = async (who: Person, name: string) => who.rpc('submit_with_photo',
    { p_task_id: await taken(home, name, {}, who), p_photo: (await shrink(page, pretty)).base64 })
  await taken(home, 'שולחן', {}, a)
  await taken(home, long, { needsPhoto: true }, a)
  await post(b, long)
  await post(a, 'פינוי מדיח')
  const check = async (where: string, part = 'dialog[open]') => {
    const faults = await page.evaluate(part => {
      const root = document.querySelector(part) ?? document.querySelector('main')!
      return {
        out: [...root.querySelectorAll('*')].filter(e => {
          const box = e.getBoundingClientRect()
          return !e.closest('.sr-only') && box.width > 0 && (box.left < -0.5 || box.right > innerWidth + 0.5 || e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0)
        }).map(e => `${e.className} ${e.textContent}`),
        small: [...root.querySelectorAll('button, label.tick')].filter(e => {
          const box = e.getBoundingClientRect()
          return box.width > 0 && (box.width < 43.9 || box.height < 43.9)
        }).map(e => e.textContent),
        wide: document.documentElement.scrollWidth - innerWidth
      }
    }, part)
    expect(faults, where).toEqual({ out: [], small: [], wide: 0 })
  }
  for (const [width, height] of [[320, 568], [390, 844], [412, 915]]) for (const size of ['100%', '200%']) {
    await page.setViewportSize({ width, height })
    const name = (what: string) => `${what}-${width}${size === '200%' ? '-large' : ''}-${project.name}`
    for (const who of [a, home.owner]) {
      await page.evaluate(user => { localStorage.setItem('hc.devUser', JSON.stringify({ id: user })) }, who.userId)
      await page.goto(`/?tab=${who === a ? 'board' : 'parents'}`)
      await page.addStyleTag({ content: `html { font-size: ${size} }` })
      if (who === a) {
        await expect(card(page, long)).toBeVisible()
        await settle(page)
        await check(name('board'))
        await card(page, 'שולחן').evaluate(e => e.scrollIntoView({ block: 'start' }))
        await shot(page, name('board'))
        await shoot(page, cameraButton(card(page, long)), pretty)
        await expect(picture(page)).toBeVisible()
        await expect.poll(() => dialog(page).evaluate(e => e.scrollTop), name('send')).toBe(0)
        await check(name('send'))
        await shot(page, name('send'))
      } else {
        await expect(look(page, long)).toBeVisible()
        await settle(page)
        await check(name('approvals'))
        await shot(page, name('approvals'))
        await look(page, long).click()
        await expect(picture(page)).toBeVisible()
        await settle(page)
        expect(await dialog(page).evaluate(e => e.scrollTop), name('look')).toBe(0)
        await check(name('look'))
        await shot(page, name('look'))
        await dialog(page).getByRole('button', { name: 'חזרה' }).click()
        await toPart(page, 'מטלות')
        await check(name('chores'))
        await shot(page, name('chores'))
        await page.getByRole('button', { name: 'מטלה חדשה' }).click()
        const tick = dialog(page).getByRole('checkbox', { name: /לבקש תמונה/ })
        await tick.evaluate(e => e.scrollIntoView({ block: 'center' }))
        await check(name('form'), 'dialog[open] .tick')
        await shot(page, name('form'))
      }
    }
  }
})
