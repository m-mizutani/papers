import cases from '../../../testdata/markup/cases.json'
import { fromDoc, toDoc } from './tiptap'

describe('editor document conversion', () => {
  it('keeps the formatting of every canonical case', () => {
    // The nesting order may change (bold inside or outside a colour), the
    // formatting of each character may not.
    for (const c of cases as { in: string; normalized?: string; error?: boolean }[]) {
      if (c.error || c.normalized === undefined) continue
      const doc = toDoc(c.normalized)
      const again = toDoc(fromDoc(doc))
      const flat = (d: typeof doc) => (d.content[0]?.content ?? []).flatMap((n) => n.type === 'text' ? [...n.text].map((ch) => ch + JSON.stringify([...(n.marks ?? [])].sort((a, b) => a.type.localeCompare(b.type)))) : ['\n'])
      expect(flat(again)).toEqual(flat(doc))
    }
  })

  it('writes marks in one canonical order', () => {
    const doc = toDoc('')
    doc.content[0] = { type: 'paragraph', content: [
      { type: 'text', text: 'a', marks: [{ type: 'italic' }, { type: 'bold' }, { type: 'color', attrs: { color: 'red' } }] },
      { type: 'text', text: 'b', marks: [{ type: 'color', attrs: { color: 'red' } }, { type: 'bold' }, { type: 'italic' }] },
      { type: 'hardBreak' },
      { type: 'text', text: 'x_y' },
    ] }
    expect(fromDoc(doc)).toBe('[***ab***]{.red}\nx_y')
  })

  it('turns mentions into atoms and back (T5)', () => {
    const id = '1csQdaLtbzOEz6NzfMfH6Z'
    const src = `Ask **[@Masayoshi Mizutani]{user=${id}} now** [@A \\] B]{user=${id}}`
    const doc = toDoc(src)
    expect(doc.content[0]?.content).toContainEqual({ type: 'mention', attrs: { userId: id, name: 'Masayoshi Mizutani' }, marks: [{ type: 'bold' }] })
    expect(doc.content[0]?.content).toContainEqual({ type: 'mention', attrs: { userId: id, name: 'A ] B' } })
    expect(fromDoc(doc)).toBe(src)
  })

  it('shows invalid markup as text', () => {
    expect(toDoc('[a]{.neon}').content[0]?.content?.[0]).toEqual({ type: 'text', text: '[a]{.neon}' })
  })
})

describe('comment ranges in the editor document', () => {
  const a = '1aCommentAAAAAAAAAAAAA'
  const b = '1bCommentBBBBBBBBBBBBB'

  it('keeps a comment range through the editor document (T7)', () => {
    const src = `Confirm the [**rollback plan**]{comment=${a}} today`
    const doc = toDoc(src)
    expect(doc.content[0]?.content).toContainEqual({ type: 'text', text: 'rollback plan', marks: [{ type: 'comment', attrs: { id: a } }, { type: 'bold' }] })
    expect(fromDoc(doc)).toBe(src)
  })

  it('keeps two overlapping ranges (T7)', () => {
    const src = `[goes ]{comment=${b}}[[live at]{comment=${b}}]{comment=${a}}[ 10:00]{comment=${b}}`
    expect(fromDoc(toDoc(src))).toBe(src)
  })

  it('writes a range being written with its ref', () => {
    const doc = toDoc('plan A or plan B')
    doc.content[0] = { type: 'paragraph', content: [
      { type: 'text', text: 'plan A or ' },
      { type: 'text', text: 'plan', marks: [{ type: 'comment', attrs: { id: 'ref:c1' } }] },
      { type: 'text', text: ' B' },
    ] }
    expect(fromDoc(doc)).toBe('plan A or [plan]{comment=ref:c1} B')
  })
})
