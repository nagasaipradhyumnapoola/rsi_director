import { describe, expect, it } from 'vitest'
import { serviceEndpoint } from './endpoint.js'
import { FrameDecoder, encodeFrame } from './frames.js'
import { Params } from './params.js'

describe('frames', () => {
  it('splits a stream into frames however it is cut', () => {
    const decoder = new FrameDecoder()
    const text = encodeFrame({ id: 1, method: 'a' }) + encodeFrame({ id: 2, method: 'b' })
    const frames = [...text].flatMap((char) => decoder.push(char))
    expect(frames).toEqual([
      { id: 1, method: 'a' },
      { id: 2, method: 'b' }
    ])
  })

  it('keeps multi-byte characters whole across chunks', () => {
    const decoder = new FrameDecoder()
    const bytes = Buffer.from(encodeFrame({ id: 1, method: 'café ✓' }))
    const frames = [...bytes].flatMap((byte) => decoder.push(Buffer.from([byte])))
    expect(frames).toEqual([{ id: 1, method: 'café ✓' }])
  })

  it('refuses a frame that is too long or not JSON', () => {
    expect(() => new FrameDecoder(16).push('x'.repeat(32))).toThrow(/longer than/)
    expect(() => new FrameDecoder().push('{nope\n')).toThrow(/not valid JSON/)
  })
})

describe('params', () => {
  it('names the field that has the wrong shape', () => {
    const params = new Params({ mission: '', limit: 1.5, decision: 'maybe' }, 'test')
    expect(() => params.str('mission')).toThrow(/mission must be non-empty text/)
    expect(() => params.int('limit', 1, 10)).toThrow(/limit must be a whole number/)
    expect(() => params.oneOf('decision', ['grant', 'decline'])).toThrow(/grant, decline/)
    expect(new Params(undefined, 'test').optStr('missing')).toBeUndefined()
    expect(() => new Params([], 'test')).toThrow(/object of params/)
  })
})

describe('endpoint', () => {
  it('gives each profile its own address', () => {
    const a = serviceEndpoint('C:\\Users\\me\\Director', 'win32')
    expect(a).toMatch(/^\\\\\.\\pipe\\director-[0-9a-f]{20}$/)
    expect(serviceEndpoint('c:\\users\\me\\director', 'win32')).toBe(a)
    expect(serviceEndpoint('/home/me/director', 'linux')).toBe('/home/me/director/directord.sock')
    const long = serviceEndpoint(`/home/me/${'x'.repeat(120)}`, 'linux')
    expect(long).toMatch(/director-[0-9a-f]{20}\.sock$/)
  })
})
