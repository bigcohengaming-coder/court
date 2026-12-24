// A photo from the camera, made small enough to send. Drawing it anew also leaves behind all that a
// phone hides in a photo: where it was taken, when, and with what.
import { AppError } from './errors'

const LONGEST = 1280
/** In bytes. The server takes 400,000. */
const MOST = 250_000
const QUALITIES = [0.8, 0.65, 0.5]

const badPhoto = () => new AppError('BAD_PHOTO')

/** That size with its longest side no longer than that. */
export function fitted(width: number, height: number, longest: number) {
  const scale = Math.min(1, longest / Math.max(width, height))
  return [width, height].map(n => Math.max(1, Math.round(n * scale))) as [number, number]
}

/** The best that is small enough: gives up some quality first, and then size. */
export async function smallEnough(encode: (longest: number, quality: number) => Promise<Blob | null>) {
  for (let longest = LONGEST; longest > 200; longest *= 0.75)
    for (const quality of QUALITIES) {
      const blob = await encode(Math.round(longest), quality)
      if (blob?.type !== 'image/jpeg') throw badPhoto()
      if (blob.size <= MOST) return blob
    }
  throw badPhoto()
}

/** An <img>, since every browser turns one the way its phone was held. */
async function decode(file: Blob) {
  const url = URL.createObjectURL(file)
  try {
    return await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image()
      image.onload = () => image.naturalWidth ? resolve(image) : reject(badPhoto())
      image.onerror = () => reject(badPhoto())
      image.src = url
    })
  } finally {
    URL.revokeObjectURL(url)
  }
}

const base64 = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader()
  reader.onload = () => resolve((reader.result as string).split(',')[1])
  reader.onerror = () => reject(badPhoto())
  reader.readAsDataURL(blob)
})

/** Upright, 1280 at its longest side, a JPEG of 250,000 bytes at most, as base64. Throws BAD_PHOTO. */
export async function shrink(file: Blob): Promise<string> {
  const canvas = document.createElement('canvas')
  try {
    const image = await decode(file)
    return await base64(await smallEnough((longest, quality) => {
      const [width, height] = fitted(image.naturalWidth, image.naturalHeight, longest)
      if (canvas.width !== width || canvas.height !== height) {
        Object.assign(canvas, { width, height })
        const context = canvas.getContext('2d')!
        // Behind a picture that can be seen through, which a JPEG cannot.
        context.fillStyle = '#fff'
        context.fillRect(0, 0, width, height)
        context.imageSmoothingQuality = 'high'
        context.drawImage(image, 0, 0, width, height)
      }
      return new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality))
    }))
  } catch {
    throw badPhoto()
  } finally {
    // An iPhone holds on to a canvas for as long as it has a size.
    canvas.width = canvas.height = 0
  }
}

/** For an <img>. It is the photo itself, so there is no address to give back when it is gone. */
export const shownAs = (photo: string) => `data:image/jpeg;base64,${photo}`
