import { describe, expect, it } from 'vitest'
import type { Block, BlockProps, BlockType } from '../api/types'
import { CLIPBOARD_KEY, copyBlocks, forget, matching, pasteBatch, pasteOps, save, toMarkdown, uploadsFor, type Copied, type CopiedBlock } from './clipboard'

const actor = { kind: 'user' as const, id: 'u' }
let seq = 0
function blk(type: BlockType, content = '', props: BlockProps = {}, extra: Partial<Block> = {}): Block {
  seq++
  return {
    id: `b${seq}`, workspace_id: 'w', paper_id: 'p', order: `a${seq}`, type, content, props, rev: 3,
    created_by: actor, created_at: '', updated_by: actor, updated_at: '', ...extra,
  } as Block
}
const cp = (type: BlockType, content = '', props: BlockProps = {}): CopiedBlock => ({ type, content, props })

const links = {
  paper: (id: string) => `https://papers.example/ws/w/p/${id}`,
  attachment: (id: string) => `https://papers.example/api/v1/workspaces/w/papers/p/attachments/${id}`,
  title: (id: string) => (id === 'kid' ? 'Child' : ''),
}

const ID = '1aCommentAAAAAAAAAAAAA'

class MemStorage {
  m = new Map<string, string>()
  getItem(k: string) { return this.m.get(k) ?? null }
  setItem(k: string, v: string) { this.m.set(k, v) }
  removeItem(k: string) { this.m.delete(k) }
}
const storage = () => new MemStorage() as unknown as Storage

describe('toMarkdown', () => {
  it('writes each type as markdown.Render does, with absolute links (T1)', () => {
    const md = toMarkdown([
      cp('paragraph', 'Hello **world**'),
      cp('heading', 'Title', { level: 1 }),
      cp('heading', 'Sub', { level: 3 }),
      cp('quote', 'a\n\nb'),
      cp('callout', 'Note'),
      cp('todo', 'done', { checked: true }),
      cp('code', 'x := 1', { language: 'go' }),
      cp('mermaid', 'graph TD'),
      cp('divider'),
      cp('image', 'cap', { attachment_id: 'att' }),
      cp('image', '', { url: 'https://img.example/a.png' }),
      cp('paper', '', { paper_id: 'kid' }),
      cp('paper', '', { paper_id: 'gone' }),
    ], links)
    expect(md).toBe([
      'Hello **world**',
      '## Title',
      '#### Sub',
      '> a\n>\n> b',
      '> [!NOTE]\n> Note',
      '- [x] done',
      '```go\nx := 1\n```',
      '```mermaid\ngraph TD\n```',
      '---',
      '![cap](https://papers.example/api/v1/workspaces/w/papers/p/attachments/att)',
      '![](https://img.example/a.png)',
      '[Child](https://papers.example/ws/w/p/kid)',
      '[Untitled](https://papers.example/ws/w/p/gone)',
    ].join('\n\n') + '\n')
  })

  it('keeps consecutive list items in one list and numbers them (T2)', () => {
    const md = toMarkdown([
      cp('bulleted_list_item', 'a'), cp('bulleted_list_item', 'b', { indent: 1 }),
      cp('paragraph', 'p'),
      cp('numbered_list_item', 'one'), cp('numbered_list_item', 'two'),
    ], links)
    expect(md).toBe('- a\n  - b\n\np\n\n1. one\n2. two\n')
  })

  it('writes a table with a header row as a GFM table (T3)', () => {
    const md = toMarkdown([{ type: 'table', content: '', props: { header_row: true }, cells: [['H1', 'H2'], ['a', '**b**']] }], links)
    expect(md).toBe('| H1 | H2 |\n| --- | --- |\n| a | **b** |\n')
  })

  it('escapes pipes and line breaks in cells and leaves the header empty without a header row (T4)', () => {
    const md = toMarkdown([{ type: 'table', content: '', props: { header_row: false }, cells: [['', 'a|b'], ['x\ny', '']] }], links)
    expect(md).toBe('|  |  |\n| --- | --- |\n|  | a\\|b |\n| x<br>y |  |\n')
  })

  it('drops papers’ own markup: colours, comment ranges and mentions (T5)', () => {
    const md = toMarkdown([cp('paragraph', `[red]{.red} [@ann]{user=${ID}} [range]{comment=${ID}} **bold**`)], links)
    expect(md).toBe('red @ann range **bold**\n')
  })
})

describe('copyBlocks and pasteOps', () => {
  it('builds one insert per block after the target, each after the one before; a table carries its cells (T6)', () => {
    const table = blk('table', '', { header_row: true, rows: [{ id: 'r2', order: 'b' }, { id: 'r1', order: 'a' }], cols: [{ id: 'c1', order: 'a' }] })
    const cells = [
      blk('table_cell', 'head', { row_id: 'r1', col_id: 'c1' }, { parent_id: table.id }),
      blk('table_cell', 'body', { row_id: 'r2', col_id: 'c1' }, { parent_id: table.id }),
    ]
    const p = blk('paragraph', 'text', { indent: 1 })
    const img = blk('image', 'cap', { attachment_id: 'att' })
    const blocks = copyBlocks([p, table, img], [p, table, ...cells, img])
    expect(blocks[1]).toEqual({ type: 'table', content: '', props: { header_row: true }, cells: [['head'], ['body']] })
    const copied: Copied = { markdown: 'x', source: { ws: 'w', paper: 'p' }, blocks }

    const same = pasteOps(copied, { ws: 'w', paper: 'p' }, 'X')
    expect(same.ops).toEqual([
      { op: 'insert', ref: 'paste0', type: 'paragraph', content: 'text', props: { indent: 1 }, after: 'X' },
      { op: 'insert', ref: 'paste1', type: 'table', props: { header_row: true }, cells: [['head'], ['body']], after: 'ref:paste0' },
      { op: 'insert', ref: 'paste2', type: 'image', content: 'cap', props: { attachment_id: 'att' }, after: 'ref:paste1' },
    ])
    expect(same.refs).toEqual(['paste0', 'paste1', 'paste2'])

    // Another paper: the image needs an upload, and points to the uploaded attachment.
    expect(uploadsFor(copied, { ws: 'w', paper: 'q' })).toEqual(['att'])
    const other = pasteOps(copied, { ws: 'w', paper: 'q' }, 'X', new Map([['att', 'att2']]))
    expect(other.ops[2]?.props).toEqual({ attachment_id: 'att2' })
    const failed = pasteOps(copied, { ws: 'w', paper: 'q' }, 'X')
    expect(failed.ops).toHaveLength(2)
    expect(failed.images).toBe(1)
  })

  it('keeps no comment ranges in what is copied (T7)', () => {
    const [b] = copyBlocks([blk('paragraph', `see [this]{comment=${ID}} part`)], [])
    expect(b?.content).toBe('see this part')
    const [code] = copyBlocks([blk('code', '[a]{comment=x}')], [])
    expect(code?.content).toBe('[a]{comment=x}')
  })

  it('drops the databases of an HTML block pasted into another workspace', () => {
    const copied: Copied = { markdown: 'x', source: { ws: 'w', paper: 'p' }, blocks: [cp('html', '<p>x</p>', { databases: [{ id: 'db' }], height: 200 })] }
    expect(pasteOps(copied, { ws: 'w', paper: 'q' }, 'X').ops[0]?.props).toEqual({ databases: [{ id: 'db' }], height: 200 })
    expect(pasteOps(copied, { ws: 'v', paper: 'q' }, 'X').ops[0]?.props).toEqual({ height: 200 })
  })

  it('leaves child papers out of a paste and counts them (T8)', () => {
    const copied: Copied = { markdown: 'x', source: { ws: 'w', paper: 'p' }, blocks: [cp('paragraph', 'a'), cp('paper', '', { paper_id: 'kid' }), cp('paragraph', 'b')] }
    const plan = pasteOps(copied, { ws: 'w', paper: 'p' }, 'X')
    expect(plan.ops.map((o) => o.content)).toEqual(['a', 'b'])
    expect(plan.ops[1]?.after).toBe('ref:paste0')
    expect(plan.childPapers).toBe(1)
  })
})

describe('matching', () => {
  const copied: Copied = { markdown: 'a\n\nb\n', source: { ws: 'w', paper: 'p' }, blocks: [cp('paragraph', 'a'), cp('paragraph', 'b')] }

  it('returns the kept blocks for the same text (T9)', () => {
    const s = storage()
    save(copied, s)
    expect(matching('a\n\nb\n', s)).toEqual(copied)
  })

  it('ignores CRLF line ends and trailing blank space (T10)', () => {
    const s = storage()
    save(copied, s)
    expect(matching('a\r\n\r\nb', s)).toEqual(copied)
  })

  it('returns null for other text, nothing kept, broken JSON or a throwing storage (T11)', () => {
    const s = storage()
    save(copied, s)
    expect(matching('a\n\nc\n', s)).toBeNull()
    expect(matching('a\n\nb\n', storage())).toBeNull()
    const broken = storage()
    broken.setItem(CLIPBOARD_KEY, '{not json')
    expect(matching('a\n\nb\n', broken)).toBeNull()
    const wrong = storage()
    wrong.setItem(CLIPBOARD_KEY, JSON.stringify({ markdown: 'a\n\nb\n' }))
    expect(matching('a\n\nb\n', wrong)).toBeNull()
    const throwing = { getItem: () => { throw new Error('denied') }, setItem: () => { throw new Error('denied') }, removeItem: () => { throw new Error('denied') } } as unknown as Storage
    expect(() => save(copied, throwing)).not.toThrow()
    expect(matching('a\n\nb\n', throwing)).toBeNull()
    expect(() => forget(throwing)).not.toThrow()
  })

  it('forgets the copy when text is copied another way', () => {
    const s = storage()
    save(copied, s)
    forget(s)
    expect(matching('a\n\nb\n', s)).toBeNull()
  })
})

describe('pasteBatch', () => {
  const plan = pasteOps({ markdown: 'x', source: { ws: 'w', paper: 'p' }, blocks: [cp('paragraph', 'a')] }, { ws: 'w', paper: 'p' }, 'E')
  const edit = [{ op: 'update' as const, block_id: 'E', content: 'typed', base_rev: 2 }]

  it('replaces an empty paragraph being edited, and keeps a block with text (T12)', () => {
    expect(pasteBatch(plan, [], { id: 'E', type: 'paragraph', content: '', base_rev: 2 })).toEqual([
      ...plan.ops, { op: 'delete', block_id: 'E', base_rev: 2 },
    ])
    expect(pasteBatch(plan, edit, { id: 'E', type: 'paragraph', content: 'typed', base_rev: 2 })).toEqual([...edit, ...plan.ops])
    expect(pasteBatch(plan, [], { id: 'E', type: 'heading', content: '', base_rev: 2 })).toEqual(plan.ops)
  })
})
