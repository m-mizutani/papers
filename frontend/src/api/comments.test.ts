import { describe, expect, it } from 'vitest'
import { applyComments, blockCounts, initComments, leftOnDelete, placeOf, threadsOf } from './comments'
import type { Actor, Block, Comment } from './types'

const actor: Actor = { kind: 'human', user_id: 'u', name: 'U' }
const A = '1aCommentAAAAAAAAAAAAA'
const B = '1bCommentBBBBBBBBBBBBB'
const R = '1cReplyCCCCCCCCCCCCCCC'

const block = (id: string, content: string, extra: Partial<Block> = {}): Block => ({
  id, workspace_id: 'w', paper_id: 'p', order: id, type: 'paragraph', content, props: {}, rev: 1,
  created_by: actor, created_at: '', updated_by: actor, updated_at: '', ...extra,
})
const comment = (id: string, extra: Partial<Comment> = {}): Comment => ({
  id, workspace_id: 'w', paper_id: 'p', block_id: 'b1', body: 'hi', created_by: actor,
  created_at: '2026-11-29T10:00:00Z', updated_at: '2026-11-29T10:00:00Z', ...extra,
})
const blocks = (...bs: Block[]) => new Map(bs.map((b) => [b.id, b]))

describe('placeOf (T14)', () => {
  it('works out range, removed, block, html and block_deleted from the blocks held', () => {
    const b = block('b1', `the [plan]{comment=${A}} now`)
    expect(placeOf(comment(A, { quote: 'plan' }), b)).toBe('range')
    expect(placeOf(comment(B, { quote: 'gone' }), b)).toBe('removed')
    expect(placeOf(comment(B), b)).toBe('block')
    expect(placeOf(comment(B, { quote: 'x', selector: { exact: 'x', prefix: '', suffix: '', position: 0 } }), b)).toBe('html')
    expect(placeOf(comment(A, { quote: 'plan' }), undefined)).toBe('block_deleted')
  })

  it('reads a code block text as text, not as a range', () => {
    expect(placeOf(comment(A, { quote: 'plan' }), block('b1', `[plan]{comment=${A}}`, { type: 'code' }))).toBe('removed')
  })
})

describe('applyComments (T28)', () => {
  it('takes newer states and ignores older ones', () => {
    const s = initComments([comment(A, { body: 'new', updated_at: '2026-11-29T11:00:00Z' })])
    expect(applyComments(s, [comment(A, { body: 'old' })])).toBe(s)
    const next = applyComments(s, [comment(A, { body: 'newer', updated_at: '2026-11-29T12:00:00Z' })])
    expect(next.byId.get(A)?.body).toBe('newer')
  })

  it('ignores the same state twice and a put after a delete', () => {
    const s = initComments([comment(A)])
    expect(applyComments(s, [comment(A)])).toBe(s)
    const del = applyComments(s, [], [A])
    expect(del.byId.has(A)).toBe(false)
    expect(applyComments(del, [comment(A, { updated_at: '2026-11-29T13:00:00Z' })]).byId.has(A)).toBe(false)
  })

  it('keeps the version link of a deleted block', () => {
    const s = initComments([comment(A, { version: 3, block_text: 'x' })])
    expect(applyComments(s, [comment(A, { block_text: 'x', resolved_at: '2026-11-29T11:00:00Z', updated_at: '2026-11-29T11:00:00Z' })]).byId.get(A)?.version).toBe(3)
  })
})

describe('threadsOf and counts', () => {
  const bs = blocks(block('b1', `[plan]{comment=${A}}`), block('b2', 'two'), block('c1', '', { type: 'table_cell', parent_id: 't1' }))
  const pos = (id: string) => ['b1', 'b2', 't1', 'c1'].indexOf(id)
  const s = initComments([
    comment(B, { block_id: 'b2', created_at: '2026-11-29T09:00:00Z' }),
    comment(A, { quote: 'plan' }),
    comment(R, { block_id: undefined, reply_to: A, created_at: '2026-11-29T10:05:00Z' }),
    comment('gone1', { block_id: 'bx', block_text: 'old' }),
    comment('res1', { block_id: 'b2', resolved_at: '2026-11-29T11:00:00Z', created_at: '2026-11-29T09:30:00Z' }),
    comment('cell1', { block_id: 'c1' }),
  ])
  const threads = threadsOf(s, bs, pos)

  it('orders threads by block, then time, deleted blocks last, replies under their first comment', () => {
    expect(threads.map((t) => t.first.id)).toEqual([A, B, 'res1', 'cell1', 'gone1'])
    expect(threads[0]?.replies.map((c) => c.id)).toEqual([R])
    expect(threads[4]?.place).toBe('block_deleted')
  })

  it('counts open threads per block, cells at their table', () => {
    expect(Object.fromEntries(blockCounts(threads, bs))).toEqual({ b1: 1, b2: 1, t1: 1 })
  })

  it('counts the first comments a delete leaves, less those that move with the text (T19)', () => {
    expect(leftOnDelete(threads, ['b2'])).toBe(2)
    expect(leftOnDelete(threads, ['b1'])).toBe(1)
    expect(leftOnDelete(threads, ['b1'], new Map([['b0', `x[plan]{comment=${A}}`]]))).toBe(0)
    expect(leftOnDelete(threads, ['bx'])).toBe(0)
  })
})
