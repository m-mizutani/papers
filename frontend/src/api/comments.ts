import { commentRanges } from '../markup/markup'
import type { Block, BlockType, Comment, CommentPlace } from './types'

// Client-side model of a paper's comments (docs/model.md D25). Changes
// arrive as resulting states (an ops answer or the change feed) and apply
// idempotently: a state older than the copy held is ignored, and a comment
// once deleted is not brought back by a late put. The place of a first
// comment is worked out again from the blocks held, as the server does.

export interface CommentsState {
  byId: Map<string, Comment>
  /** Deleted comments: a put that arrives after the delete is ignored. */
  gone: Set<string>
}

export function initComments(list: Comment[]): CommentsState {
  return { byId: new Map(list.map((c) => [c.id, c])), gone: new Set() }
}

/** Applies comment states and deletions. Returns the same object if nothing changed. */
export function applyComments(state: CommentsState, put: Comment[], deleted: string[] = []): CommentsState {
  let byId: Map<string, Comment> | undefined
  let gone: Set<string> | undefined
  const writable = () => (byId ??= new Map(state.byId))
  for (const id of deleted) {
    if (!(gone ?? state.gone).has(id)) (gone ??= new Set(state.gone)).add(id)
    if ((byId ?? state.byId).has(id)) writable().delete(id)
  }
  for (const c of put) {
    if ((gone ?? state.gone).has(c.id)) continue
    const cur = (byId ?? state.byId).get(c.id)
    if (cur && Date.parse(cur.updated_at) > Date.parse(c.updated_at)) continue
    if (cur && JSON.stringify({ ...cur, place: undefined, version: undefined }) === JSON.stringify({ ...c, place: undefined, version: undefined })) continue
    // the list's version link stays until the list is read again
    writable().set(c.id, cur?.version && !c.version ? { ...c, version: cur.version } : c)
  }
  if (!byId && !gone) return state
  return { byId: byId ?? state.byId, gone: gone ?? state.gone }
}

const MARKUP = new Set<BlockType>(['paragraph', 'heading', 'quote', 'bulleted_list_item', 'numbered_list_item', 'todo', 'callout', 'table_cell', 'image'])

/** The comment IDs a block's text holds a range of. */
export function spanIds(b: Block | undefined): Set<string> {
  if (!b || !MARKUP.has(b.type)) return new Set()
  return new Set(commentRanges(b.content).map((r) => r.id))
}

/** A first comment's place, from its block (undefined when the block is gone). */
export function placeOf(c: Comment, b: Block | undefined): CommentPlace {
  if (!b) return 'block_deleted'
  if (c.selector) return 'html'
  if (!c.quote) return 'block'
  return spanIds(b).has(c.id) ? 'range' : 'removed'
}

/** A first comment with its replies, oldest first. */
export interface Thread {
  first: Comment
  replies: Comment[]
  place: CommentPlace
}

const byCreated = (a: Comment, b: Comment) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

/**
 * The threads in the order the list shows them: by the place of their block
 * in the paper (`position`, cells at their table's), then by creation time;
 * those of deleted blocks last.
 */
export function threadsOf(state: CommentsState, blocks: Map<string, Block>, position: (blockId: string) => number): Thread[] {
  const replies = new Map<string, Comment[]>()
  const firsts: Comment[] = []
  for (const c of state.byId.values()) {
    if (c.reply_to) replies.set(c.reply_to, [...(replies.get(c.reply_to) ?? []), c])
    else firsts.push(c)
  }
  const threads = firsts.map((first) => ({ first, replies: (replies.get(first.id) ?? []).sort(byCreated), place: placeOf(first, blocks.get(first.block_id ?? '')) }))
  const pos = (t: Thread) => (t.place === 'block_deleted' ? Number.MAX_SAFE_INTEGER : position(t.first.block_id ?? ''))
  return threads.sort((a, b) => pos(a) - pos(b) || byCreated(a.first, b.first))
}

export const isOpen = (t: Thread) => !t.first.resolved_at && t.place !== 'block_deleted'

/** The open threads per block (a cell's count goes to its table). */
export function blockCounts(threads: Thread[], blocks: Map<string, Block>): Map<string, number> {
  const out = new Map<string, number>()
  for (const t of threads) {
    if (!isOpen(t)) continue
    const b = blocks.get(t.first.block_id ?? '')
    const id = b?.parent_id && b.type === 'table_cell' ? b.parent_id : t.first.block_id ?? ''
    out.set(id, (out.get(id) ?? 0) + 1)
  }
  return out
}

/**
 * How many first comments a batch leaves on the blocks it deletes: those of
 * the deleted blocks (resolved ones too), less those whose range moves with
 * the text into a block the batch writes (`written`, block ID to text).
 */
export function leftOnDelete(threads: Thread[], deleted: Iterable<string>, written: Map<string, string> = new Map()): number {
  const del = new Set(deleted)
  const moved = new Set<string>()
  for (const content of written.values()) commentRanges(content).forEach((r) => moved.add(r.id))
  return threads.filter((t) => t.place !== 'block_deleted' && del.has(t.first.block_id ?? '') && !moved.has(t.first.id)).length
}
