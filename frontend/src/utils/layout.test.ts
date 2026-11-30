import { describe, expect, it } from 'vitest'
import { NARROW_W, initialDrawer, isNarrow } from './layout'

describe('initialDrawer', () => {
  it('T6 restores the stored choice only on a wide screen', () => {
    expect(initialDrawer('1', 1280)).toBe(true)
    expect(initialDrawer('1', 412)).toBe(false)
    expect(initialDrawer(null, 1280)).toBe(false)
    expect(initialDrawer('0', 1280)).toBe(false)
  })

  it('T7 counts 860px as a phone and 861px as wide', () => {
    expect(NARROW_W).toBe(860)
    expect(isNarrow(860)).toBe(true)
    expect(isNarrow(861)).toBe(false)
    expect(initialDrawer('1', 860)).toBe(false)
    expect(initialDrawer('1', 861)).toBe(true)
  })
})
