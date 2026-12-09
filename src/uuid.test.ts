import { afterEach, describe, expect, it, vi } from 'vitest'
import { uuid } from './uuid'

describe('uuid', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('makes a v4 UUID without randomUUID (plain HTTP pages)', () => {
    const real = globalThis.crypto
    vi.stubGlobal('crypto', { getRandomValues: (a: Uint8Array) => real.getRandomValues(a) })
    const id = uuid()
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(uuid()).not.toBe(id)
  })
})
