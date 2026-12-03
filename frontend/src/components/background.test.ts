import { describe, expect, it } from 'vitest'
import type { Block, BlockProps, BlockType } from '../api/types'
import { backgroundOf, backgroundOps, keepBackground, sharedBackground, withBackground } from './background'

const actor = { kind: 'human' as const, user_id: 'u', name: 'U' }
let n = 0
function blk(type: BlockType, props: BlockProps = {}, rev = 1): Block {
  n++
  return { id: `b${n}`, workspace_id: 'ws', paper_id: 'p', order: 'V', type, content: `c${n}`, props, rev, created_by: actor, created_at: '', updated_by: actor, updated_at: '' }
}
const cell = (row: string, col: string, background?: string, rev = 1) => blk('table_cell', { row_id: row, col_id: col, ...(background ? { background } : {}) }, rev)

describe('backgroundOf', () => {
  it('reads a palette colour on the types that keep one', () => {
    expect(backgroundOf('paragraph', { background: 'red' })).toBe('red')
    expect(backgroundOf('table_cell', { background: 'green' })).toBe('green')
    expect(backgroundOf('code', { background: 'red' })).toBeUndefined()
    expect(backgroundOf('paragraph', { background: 'teal' })).toBeUndefined()
    expect(backgroundOf('paragraph', {})).toBeUndefined()
  })
})

describe('withBackground and keepBackground', () => {
  it('sets and removes the colour, leaving the other props', () => {
    expect(withBackground({ indent: 2 }, 'blue')).toEqual({ indent: 2, background: 'blue' })
    expect(withBackground({ indent: 2, background: 'blue' }, undefined)).toEqual({ indent: 2 })
    expect(keepBackground({ indent: 2, background: 'blue' })).toEqual({ background: 'blue' })
    expect(keepBackground({ indent: 2 })).toEqual({})
  })
})

describe('backgroundOps', () => {
  it('T8: a row of three cells becomes three updates in one list, each on its own revision', () => {
    const row = [cell('r2', 'c1', undefined, 1), cell('r2', 'c2', undefined, 4), cell('r2', 'c3', undefined, 2)]
    const ops = backgroundOps(row, 'red')
    expect(ops).toEqual(row.map((c) => ({ op: 'update', block_id: c.id, base_rev: c.rev, props: { row_id: 'r2', col_id: c.props.col_id, background: 'red' } })))
    expect(ops.every((o) => o.content === undefined)).toBe(true)
  })
  it('T9: clearing a column skips the cells that have no colour', () => {
    const col = [cell('r1', 'c1', 'red'), cell('r2', 'c1'), cell('r3', 'c1', 'blue'), cell('r4', 'c1')]
    const ops = backgroundOps(col, undefined)
    expect(ops.map((o) => o.block_id)).toEqual([col[0]?.id, col[2]?.id])
    expect(ops.every((o) => o.props?.background === undefined && o.props?.row_id !== undefined)).toBe(true)
  })
  it('sends nothing for blocks already in that colour or of types without one', () => {
    expect(backgroundOps([cell('r', 'c', 'red'), blk('code')], 'red')).toEqual([])
  })
})

describe('sharedBackground', () => {
  it('T10: marks the colour only when every cell has it', () => {
    expect(sharedBackground([cell('r', 'a', 'red'), cell('r', 'b', 'red'), cell('r', 'c')])).toBeNull()
    expect(sharedBackground([cell('r', 'a', 'red'), cell('r', 'b', 'red')])).toBe('red')
    expect(sharedBackground([cell('r', 'a'), cell('r', 'b')])).toBeUndefined()
  })
})
