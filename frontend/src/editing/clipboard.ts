import type { Block, BlockProps, BlockType, Op } from '../api/types'
import { sortedLines } from '../api/paperState'
import { standardMarkdown, withoutComments } from '../markup/markup'

// Copying, cutting and pasting selected blocks (spec: block clipboard).
// The clipboard holds only Markdown (text/plain), so anything outside papers
// receives Markdown. What it takes to rebuild the blocks is kept beside it
// in this browser's localStorage under CLIPBOARD_KEY; a paste whose text is
// the Markdown kept there pastes those blocks, and any other text is pasted
// line by line as before.

export const CLIPBOARD_KEY = 'papers.clipboard'

/** The most blocks one paste inserts: the server's default operations per batch. */
export const MAX_PASTE_OPS = 300

/** Types whose content is inline markup (model.BlockType.UsesMarkup). */
const MARKUP_TYPES = new Set<BlockType>(['paragraph', 'heading', 'quote', 'bulleted_list_item', 'numbered_list_item', 'todo', 'callout', 'image', 'table_cell'])

/** One copied block: what an insert needs, without IDs or revisions. */
export interface CopiedBlock {
  type: BlockType
  content: string
  props: BlockProps
  /** A table's cells, row by row in order. */
  cells?: string[][]
}

/** What localStorage keeps for the last copy. */
export interface Copied {
  /** Exactly the text put on the clipboard (LF line ends). */
  markdown: string
  /** Where the blocks were copied from: attachments are read from there. */
  source: { ws: string; paper: string }
  blocks: CopiedBlock[]
}

/** Absolute links and child titles the Markdown needs. */
export interface Links {
  paper: (id: string) => string
  attachment: (id: string) => string
  title: (paperId: string) => string
}

/** The selected top-level blocks (list order) as they are kept; all gives the cells of tables. */
export function copyBlocks(selected: Block[], all: Iterable<Block>): CopiedBlock[] {
  const list = [...all]
  return selected.map((b) => {
    if (b.type === 'table') {
      const cells = new Map<string, string>()
      for (const c of list) {
        if (c.parent_id === b.id) cells.set(`${c.props.row_id ?? ''}:${c.props.col_id ?? ''}`, withoutComments(c.content))
      }
      const cols = sortedLines(b.props.cols)
      const grid = sortedLines(b.props.rows).map((r) => cols.map((c) => cells.get(`${r.id}:${c.id}`) ?? ''))
      return { type: b.type, content: '', props: { header_row: !!b.props.header_row }, cells: grid }
    }
    // Table lines and a cell's place belong to the original table.
    const props: BlockProps = { ...b.props }
    delete props.rows
    delete props.cols
    delete props.row_id
    delete props.col_id
    return { type: b.type, content: MARKUP_TYPES.has(b.type) ? withoutComments(b.content) : b.content, props }
  })
}

function prefixLines(s: string, prefix: string): string {
  return s.split('\n').map((l) => (l === '' ? prefix.trimEnd() : prefix + l)).join('\n')
}

const isListItem = (t: BlockType) => t === 'bulleted_list_item' || t === 'numbered_list_item' || t === 'todo'

function escapeCell(s: string): string {
  return s.replaceAll('|', '\\|').replaceAll('\n', '<br>')
}

function tableMarkdown(b: CopiedBlock): string {
  const grid = b.cells ?? []
  const n = grid[0]?.length ?? 0
  const row = (cs: string[]) => `| ${cs.join(' | ')} |`
  const cells = grid.map((r) => r.map((c) => escapeCell(standardMarkdown(c))))
  const head = b.props.header_row && cells.length > 0 ? cells[0] ?? [] : Array<string>(n).fill('')
  const body = b.props.header_row ? cells.slice(1) : cells
  return [row(head), row(Array<string>(n).fill('---')), ...body.map(row)].join('\n')
}

/**
 * The blocks as standard Markdown, in the shape pkg/usecase/markdown.Render
 * gives a paper (without its title): consecutive list items form one list,
 * everything else is separated by a blank line. Papers' own markup is left
 * out, and images and child papers link to their absolute URLs.
 */
export function toMarkdown(blocks: CopiedBlock[], links: Links): string {
  const parts: string[] = []
  let numbered = 0
  blocks.forEach((b, idx) => {
    numbered = b.type === 'numbered_list_item' ? numbered + 1 : 0
    const indent = '  '.repeat(b.props.indent ?? 0)
    const text = MARKUP_TYPES.has(b.type) ? standardMarkdown(b.content) : b.content
    let s: string
    switch (b.type) {
      case 'heading':
        s = `${'#'.repeat((b.props.level ?? 1) + 1)} ${text}`
        break
      case 'quote':
        s = prefixLines(text, '> ')
        break
      case 'callout':
        s = `> [!NOTE]\n${prefixLines(text, '> ')}`
        break
      case 'bulleted_list_item':
        s = `${indent}- ${text}`
        break
      case 'numbered_list_item':
        s = `${indent}${numbered}. ${text}`
        break
      case 'todo':
        s = `${indent}- [${b.props.checked ? 'x' : ' '}] ${text}`
        break
      case 'code':
        s = `\`\`\`${b.props.language ?? ''}\n${text}\n\`\`\``
        break
      case 'mermaid':
      case 'svg':
      case 'html':
        s = `\`\`\`${b.type}\n${text}\n\`\`\``
        break
      case 'divider':
        s = '---'
        break
      case 'image':
        s = `![${text}](${b.props.attachment_id ? links.attachment(b.props.attachment_id) : b.props.url ?? ''})`
        break
      case 'paper':
        s = `[${links.title(b.props.paper_id ?? '') || 'Untitled'}](${links.paper(b.props.paper_id ?? '')})`
        break
      case 'table':
        s = tableMarkdown(b)
        break
      default:
        s = text
    }
    const prev = blocks[idx - 1]
    if (prev && isListItem(b.type) && isListItem(prev.type) && parts.length > 0) {
      parts[parts.length - 1] += `\n${s}`
      return
    }
    parts.push(s)
  })
  return `${parts.join('\n\n')}\n`
}

const lf = (s: string) => s.replace(/\r\n?/g, '\n')

/** Keeps the copy for a later paste; a storage that throws keeps nothing. */
export function save(copied: Copied, storage: Storage | undefined = globalThis.localStorage): void {
  try {
    storage?.setItem(CLIPBOARD_KEY, JSON.stringify(copied))
  } catch {
    // Without storage a paste falls back to the Markdown.
  }
}

/** Drops the kept copy: text copied another way is not those blocks. */
export function forget(storage: Storage | undefined = globalThis.localStorage): void {
  try {
    storage?.removeItem(CLIPBOARD_KEY)
  } catch {
    // Nothing kept, nothing to drop.
  }
}

function valid(v: unknown): v is Copied {
  if (!v || typeof v !== 'object') return false
  const c = v as Copied
  return typeof c.markdown === 'string' && !!c.source && typeof c.source.ws === 'string' && typeof c.source.paper === 'string'
    && Array.isArray(c.blocks) && c.blocks.every((b) => !!b && typeof b.type === 'string' && typeof b.content === 'string' && !!b.props && typeof b.props === 'object')
}

/** The kept copy when text is its Markdown (line ends and trailing blank space aside), otherwise null. */
export function matching(text: string, storage: Storage | undefined = globalThis.localStorage): Copied | null {
  let raw: string | null | undefined
  try {
    raw = storage?.getItem(CLIPBOARD_KEY)
  } catch {
    return null
  }
  if (!raw || !text) return null
  let v: unknown
  try {
    v = JSON.parse(raw)
  } catch {
    return null
  }
  if (!valid(v)) return null
  return lf(text).trimEnd() === lf(v.markdown).trimEnd() ? v : null
}

/** The attachments a paste into target must upload first: an image from another paper cannot point to its attachment. */
export function uploadsFor(copied: Copied, target: { ws: string; paper: string }): string[] {
  if (copied.source.ws === target.ws && copied.source.paper === target.paper) return []
  return [...new Set(copied.blocks.flatMap((b) => (b.type === 'image' && b.props.attachment_id ? [b.props.attachment_id] : [])))]
}

export interface PastePlan {
  ops: Op[]
  /** The refs of the inserted blocks, in order. */
  refs: string[]
  /** Child papers left out: a child paper cannot be copied. */
  childPapers: number
  /** Images left out because their attachment could not be uploaded. */
  images: number
}

/**
 * The inserts pasting copied blocks after `after` (a block ID, '' = the
 * top), each next one after the one before it. uploaded maps an attachment
 * of another paper to the one uploaded to the target; an image whose
 * attachment is not in it is left out.
 */
export function pasteOps(copied: Copied, target: { ws: string; paper: string }, after: string, uploaded: Map<string, string> = new Map()): PastePlan {
  const reupload = new Set(uploadsFor(copied, target))
  const plan: PastePlan = { ops: [], refs: [], childPapers: 0, images: 0 }
  let prev = after
  for (const b of copied.blocks) {
    if (b.type === 'paper') {
      plan.childPapers++
      continue
    }
    let props = b.props
    // Databases an HTML block reads belong to the workspace it was copied from.
    if (props.databases && copied.source.ws !== target.ws) {
      props = { ...props }
      delete props.databases
    }
    if (b.type === 'image' && props.attachment_id && reupload.has(props.attachment_id)) {
      const id = uploaded.get(props.attachment_id)
      if (!id) {
        plan.images++
        continue
      }
      props = { ...props, attachment_id: id }
    }
    const ref = `paste${plan.refs.length}`
    plan.ops.push(b.type === 'table'
      ? { op: 'insert', ref, type: 'table', props: { header_row: !!props.header_row }, cells: b.cells ?? [], after: prev }
      : { op: 'insert', ref, type: b.type, content: b.content, props, after: prev })
    plan.refs.push(ref)
    prev = `ref:${ref}`
  }
  return plan
}

/** The block being edited when a paste comes: its unsent edit goes first, and an empty paragraph is replaced. */
export interface Edited {
  id: string
  type: BlockType
  content: string
  base_rev: number
}

/**
 * The batch of a paste: the edit of the block being edited (if any), then
 * the inserts. An edited block that is an empty paragraph is deleted after
 * the inserts placed behind it, so the pasted blocks take its place.
 */
export function pasteBatch(plan: PastePlan, edit: Op[], edited?: Edited): Op[] {
  if (edited && edited.type === 'paragraph' && edited.content.trim() === '' && plan.ops.length > 0) {
    return [...plan.ops, { op: 'delete', block_id: edited.id, base_rev: edited.base_rev }]
  }
  return [...edit, ...plan.ops]
}
