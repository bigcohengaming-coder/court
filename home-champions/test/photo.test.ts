// How a photo is made small enough. The real thing, with real photos, is in test/e2e/photo.spec.ts.
import { expect, test } from 'vitest'
import { fitted, smallEnough } from '../src/photo'

test('the longest side is 1280 at most, and nothing is enlarged', () => {
  expect(fitted(4000, 3000, 1280)).toEqual([1280, 960])
  expect(fitted(3000, 4000, 1280)).toEqual([960, 1280])
  expect(fitted(800, 600, 1280)).toEqual([800, 600])
  // A strip keeps at least a pixel.
  expect(fitted(10000, 2, 1280)).toEqual([1280, 1])
})

/** Tries it on a camera whose photos have such sizes, and tells what was asked of it. */
async function tried(bytes: (longest: number, quality: number) => number) {
  const asked: [number, number][] = []
  const blob = await smallEnough(async (longest, quality) => {
    asked.push([longest, quality])
    return new Blob([new Uint8Array(bytes(longest, quality))], { type: 'image/jpeg' })
  })
  return { asked, size: blob.size }
}

test('a photo that is small enough at once is not touched again', async () => {
  const { asked, size } = await tried(() => 250_000)
  expect(asked).toHaveLength(1)
  expect(asked[0][0]).toBe(1280)
  expect(size).toBe(250_000)
})

test('the quality goes down first, and only then the size', async () => {
  const { asked, size } = await tried((longest, quality) => Math.round(longest * longest * quality / 2.5))
  const [first, ...rest] = asked
  expect(rest[0][0]).toBe(first[0])
  expect(rest[0][1]).toBeLessThan(first[1])
  expect(asked.at(-1)![0]).toBeLessThan(1280)
  expect(size).toBeLessThanOrEqual(250_000)
})

test('one that never gets small, or cannot be made at all, is a bad photo', async () => {
  await expect(tried(() => 250_001)).rejects.toMatchObject({ code: 'BAD_PHOTO' })
  await expect(smallEnough(async () => null)).rejects.toMatchObject({ code: 'BAD_PHOTO' })
  // Some browsers answer with a PNG when they cannot make what was asked for.
  await expect(smallEnough(async () => new Blob(['x'], { type: 'image/png' }))).rejects.toMatchObject({ code: 'BAD_PHOTO' })
})
