import { describe, expect, it } from 'vitest'
import { fillWorker } from '../vite.config'

const source = "const VERSION = 'dev'\nconst SHELL = ['/']\n"

describe('fillWorker', () => {
  it('writes the version and the files to keep', () => {
    expect(fillWorker(source, 'abc', ['/', '/a.js'])).toBe(`const VERSION = 'abc'\nconst SHELL = ["/","/a.js"]\n`)
  })
  it.each(["const VERSION = 'dev'", "const SHELL = ['/']"])('fails the build without %s', placeholder => {
    expect(() => fillWorker(source.replace(placeholder, ''), 'abc', ['/'])).toThrow(placeholder)
  })
})
