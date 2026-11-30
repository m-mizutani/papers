// The twin of pkg/domain/markup: inline Markdown (bold, italic, strike,
// code, links), colour spans [text]{.red} / [text]{.bg-yellow} and
// mentions of users [@name]{user=ID} and the ranges comments name
// [text]{comment=ID}. Both
// implementations run testdata/markup/cases.json, so the editor writes the
// same canonical strings the server stores.

export type Kind = 'text' | 'bold' | 'italic' | 'strike' | 'code' | 'link' | 'span' | 'mention' | 'comment'

export interface MNode {
  kind: Kind
  text?: string
  children?: MNode[]
  url?: string
  color?: string
  bg?: string
  /** mention: the user's ID and the name written with it (without "@"). */
  user_id?: string
  name?: string
  /** comment: the ID of the comment whose range this is. */
  comment_id?: string
}

/** Whether id looks like a papers ID (22 characters of base62); the markup does not check that the user exists. */
export const validUserId = (id: string) => /^[0-9A-Za-z]{22}$/.test(id)

function mentionNode(label: string, attrs: string): MNode | undefined {
  const fields = attrs.split(/\s+/).filter(Boolean)
  if (fields.length !== 1 || !fields[0]?.startsWith('user=')) return undefined
  const id = fields[0].slice('user='.length)
  if (!validUserId(id)) return undefined
  let name = ''
  for (let i = 0; i < label.length; i++) {
    if (label[i] === '\\' && i + 1 < label.length && isPunct(label[i + 1])) i++
    name += label[i]
  }
  if (name.startsWith('@')) name = name.slice(1)
  if (name.trim() === '' || /[\n\r]/.test(name)) return undefined
  return { kind: 'mention', user_id: id, name }
}

function commentNode(attrs: string): MNode | undefined {
  const fields = attrs.split(/\s+/).filter(Boolean)
  if (fields.length !== 1 || !fields[0]?.startsWith('comment=')) return undefined
  const id = fields[0].slice('comment='.length)
  if (!validUserId(id)) return undefined
  return { kind: 'comment', comment_id: id }
}

export const PALETTE = ['gray', 'brown', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'red'] as const
export type PaletteColor = (typeof PALETTE)[number]

export class MarkupError extends Error {}

const isPunct = (c: string | undefined) => c !== undefined && c.length === 1 && /[!-/:-@[-`{-~]/.test(c)

function runeBefore(s: string, i: number): string {
  if (i <= 0) return ' '
  const lo = s.charCodeAt(i - 1)
  if (lo >= 0xdc00 && lo <= 0xdfff && i >= 2) return s.slice(i - 2, i)
  return s[i - 1] ?? ' '
}

function runeAt(s: string, i: number): string {
  if (i >= s.length) return ' '
  const cp = s.codePointAt(i)
  return cp === undefined ? ' ' : String.fromCodePoint(cp)
}

const isAlnum = (r: string) => /^[\p{L}\p{Nd}]$/u.test(r)
const isSpace = (r: string) => /^\s$/u.test(r)

function codeEnd(s: string, i: number): [number, number] {
  let n = 0
  while (i + n < s.length && s[i + n] === '`') n++
  let j = i + n
  while (j < s.length) {
    if (s[j] !== '`') {
      j++
      continue
    }
    let m = 0
    while (j + m < s.length && s[j + m] === '`') m++
    if (m === n) return [n, j + m]
    j += m
  }
  return [n, -1]
}

function canOpen(s: string, i: number, delim: string): boolean {
  const after = runeAt(s, i + delim.length)
  if (isSpace(after) || i + delim.length >= s.length) return false
  if (delim[0] === '_' && isAlnum(runeBefore(s, i))) return false
  if (delim.length === 1 && s.startsWith(delim + delim, i)) return false
  return true
}

function canClose(s: string, j: number, delim: string): boolean {
  if (isSpace(runeBefore(s, j))) return false
  if (delim[0] === '_' && isAlnum(runeAt(s, j + delim.length))) return false
  if (delim.length === 1 && s.startsWith(delim + delim, j)) return false
  return true
}

function findClose(s: string, from: number, delim: string): number {
  for (let j = from; j < s.length;) {
    if (s[j] === '\\' && j + 1 < s.length && isPunct(s[j + 1])) {
      j += 2
      continue
    }
    if (s[j] === '`') {
      const [, end] = codeEnd(s, j)
      if (end > 0) {
        j = end
        continue
      }
    } else if (s.startsWith(delim, j) && canClose(s, j, delim)) {
      return j
    }
    j++
  }
  return -1
}

function findBracket(s: string, i: number): number {
  let depth = 0
  for (let j = i; j < s.length; j++) {
    switch (s[j]) {
      case '\\':
        if (j + 1 < s.length && isPunct(s[j + 1])) j++
        break
      case '`': {
        const [, end] = codeEnd(s, j)
        if (end > 0) j = end - 1
        break
      }
      case '[':
        depth++
        break
      case ']':
        depth--
        if (depth === 0) return j
    }
  }
  return -1
}

class Parser {
  err?: MarkupError

  parse(s: string): MNode[] {
    const out: MNode[] = []
    let text = ''
    const flush = () => {
      if (text) {
        out.push({ kind: 'text', text })
        text = ''
      }
    }
    for (let i = 0; i < s.length;) {
      const c = s[i] as string
      if (c === '\\' && i + 1 < s.length && isPunct(s[i + 1])) {
        text += s[i + 1]
        i += 2
        continue
      }
      if (c === '`') {
        const [n, end] = codeEnd(s, i)
        if (end < 0) {
          text += s.slice(i, i + n)
          i += n
          continue
        }
        let inner = s.slice(i + n, end - n)
        if (inner.length >= 2 && inner[0] === ' ' && inner[inner.length - 1] === ' ' && inner.trim() !== '') inner = inner.slice(1, -1)
        flush()
        out.push({ kind: 'code', text: inner })
        i = end
        continue
      }
      if (s.startsWith('**', i) || s.startsWith('~~', i) || s.startsWith('__', i)) {
        const delim = s.slice(i, i + 2)
        if (canOpen(s, i, delim)) {
          const j = findClose(s, i + 2, delim)
          if (j > i + 2) {
            flush()
            out.push({ kind: delim === '~~' ? 'strike' : 'bold', children: this.parse(s.slice(i + 2, j)) })
            i = j + 2
            continue
          }
        }
        text += delim
        i += 2
        continue
      }
      if (c === '*' || c === '_') {
        if (canOpen(s, i, c)) {
          const j = findClose(s, i + 1, c)
          if (j > i + 1) {
            flush()
            out.push({ kind: 'italic', children: this.parse(s.slice(i + 1, j)) })
            i = j + 1
            continue
          }
        }
      } else if (c === '[') {
        const j = findBracket(s, i)
        if (j > i) {
          const label = s.slice(i + 1, j)
          if (s[j + 1] === '(') {
            const k = s.indexOf(')', j + 2)
            if (k >= 0) {
              let url = s.slice(j + 2, k).trim()
              const angled = url.startsWith('<') && url.endsWith('>')
              if (angled) url = url.slice(1, -1)
              if (url !== '' && (angled || !/[ \t\n]/.test(url)) && !/[<>\n]/.test(url)) {
                flush()
                out.push({ kind: 'link', url, children: this.parse(label) })
                i = k + 1
                continue
              }
            }
          }
          if (s[j + 1] === '{') {
            const k = s.indexOf('}', j + 2)
            if (k >= 0) {
              const cm = commentNode(s.slice(j + 2, k))
              if (cm) {
                flush()
                cm.children = this.parse(label)
                out.push(cm)
                i = k + 1
                continue
              }
              const m = mentionNode(label, s.slice(j + 2, k))
              if (m) {
                flush()
                out.push(m)
                i = k + 1
                continue
              }
              const n = this.span(s.slice(j + 2, k))
              if (n) {
                flush()
                n.children = this.parse(label)
                out.push(n)
                i = k + 1
                continue
              }
            }
          }
        }
      }
      text += c
      i++
    }
    flush()
    return out
  }

  span(attrs: string): MNode | undefined {
    const fields = attrs.split(/\s+/).filter(Boolean)
    if (fields.length === 0) return undefined
    const n: MNode = { kind: 'span' }
    for (const f of fields) {
      if (!f.startsWith('.')) return undefined
      let name = f.slice(1)
      let bg = false
      if (name.startsWith('bg-')) {
        name = name.slice(3)
        bg = true
      }
      if (!(PALETTE as readonly string[]).includes(name)) {
        this.err ??= new MarkupError(`unknown colour ${f}; use one of ${PALETTE.join(', ')}`)
        return undefined
      }
      if (bg) n.bg = name
      else n.color = name
    }
    return n
  }
}

function sameFormat(a: MNode, b: MNode): boolean {
  if (a.kind === 'link') return a.url === b.url
  if (a.kind === 'span') return (a.color ?? '') === (b.color ?? '') && (a.bg ?? '') === (b.bg ?? '')
  if (a.kind === 'comment') return a.comment_id === b.comment_id
  return true
}

function appendNodes(out: MNode[], nodes: MNode[]): MNode[] {
  for (const n of nodes) {
    const last = out[out.length - 1]
    if (last && last.kind === n.kind && n.kind !== 'mention' && sameFormat(last, n)) {
      if (n.kind === 'text') {
        last.text = (last.text ?? '') + (n.text ?? '')
        continue
      }
      if (n.kind !== 'code') {
        last.children = appendNodes([], [...(last.children ?? []), ...(n.children ?? [])])
        continue
      }
    }
    out.push(n)
  }
  return out
}

export function merge(nodes: MNode[]): MNode[] {
  let out: MNode[] = []
  for (const n of nodes) {
    if (n.kind === 'mention') {
      out.push(n)
      continue
    }
    if (n.kind !== 'text' && n.kind !== 'code') {
      n.children = merge(n.children ?? [])
      if (n.children.length === 0) continue
      if (n.kind === 'span' && !n.color && !n.bg) {
        out = appendNodes(out, n.children)
        continue
      }
      const flat: MNode[] = []
      for (const c of n.children) {
        if (c.kind === n.kind && n.kind !== 'link' && n.kind !== 'span' && n.kind !== 'comment') flat.push(...(c.children ?? []))
        else flat.push(c)
      }
      n.children = appendNodes([], flat)
    }
    if (n.kind === 'text' && !n.text) continue
    out = appendNodes(out, [n])
  }
  return out
}

export function parse(src: string): MNode[] {
  const p = new Parser()
  const nodes = p.parse(src)
  if (p.err) throw p.err
  return normalizeNodes(nodes)
}

const hasComment = (nodes: MNode[]): boolean => nodes.some((n) => n.kind === 'comment' || hasComment(n.children ?? []))

/**
 * The canonical form of parsed nodes: formatting merged, comments outermost
 * (the lowest ID outside), and emphasis that a comment cut keeps its spaces
 * outside its delimiters. The twin of normalizeNodes in Go.
 */
export function normalizeNodes(nodes: MNode[]): MNode[] {
  const merged = merge(nodes)
  if (!hasComment(merged)) return merged
  return merge(trimEmphasis(liftComments(merged)))
}

interface Piece { ids: string[]; node: MNode }

function withId(ids: string[], id: string): string[] {
  if (ids.includes(id)) return ids
  return [...ids, id].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

const sameIds = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i])

function splitComments(nodes: MNode[], ids: string[]): Piece[] {
  const out: Piece[] = []
  for (const n of nodes) {
    if (n.kind === 'comment') {
      out.push(...splitComments(n.children ?? [], withId(ids, n.comment_id ?? '')))
    } else if (n.kind !== 'text' && n.kind !== 'code' && n.kind !== 'mention') {
      const inner = splitComments(n.children ?? [], ids)
      for (let i = 0; i < inner.length;) {
        let j = i + 1
        while (j < inner.length && sameIds((inner[j] as Piece).ids, (inner[i] as Piece).ids)) j++
        out.push({ ids: (inner[i] as Piece).ids, node: { ...n, children: inner.slice(i, j).map((p) => p.node) } })
        i = j
      }
    } else {
      out.push({ ids, node: n })
    }
  }
  return out
}

function buildComments(pieces: Piece[], depth: number): MNode[] {
  const out: MNode[] = []
  for (let i = 0; i < pieces.length;) {
    const p = pieces[i] as Piece
    const id = p.ids[depth]
    if (id === undefined) {
      out.push(p.node)
      i++
      continue
    }
    let j = i
    while (j < pieces.length && (pieces[j] as Piece).ids[depth] === id) j++
    out.push({ kind: 'comment', comment_id: id, children: buildComments(pieces.slice(i, j), depth + 1) })
    i = j
  }
  return out
}

function liftComments(nodes: MNode[]): MNode[] {
  return buildComments(splitComments(nodes, []), 0)
}

function trimEmphasis(nodes: MNode[]): MNode[] {
  const out: MNode[] = []
  for (const n of nodes) {
    if (n.children) n.children = trimEmphasis(n.children)
    const kids = n.children ?? []
    if ((n.kind !== 'bold' && n.kind !== 'italic' && n.kind !== 'strike') || kids.length === 0) {
      out.push(n)
      continue
    }
    let lead = ''
    let trail = ''
    const first = kids[0] as MNode
    if (first.kind === 'text') {
      const t = (first.text ?? '').replace(/^\s+/u, '')
      lead = (first.text ?? '').slice(0, (first.text ?? '').length - t.length)
      first.text = t
    }
    const last = kids[kids.length - 1] as MNode
    if (last.kind === 'text') {
      const t = (last.text ?? '').replace(/\s+$/u, '')
      trail = (last.text ?? '').slice(t.length)
      last.text = t
    }
    if (lead) out.push({ kind: 'text', text: lead })
    out.push(n)
    if (trail) out.push({ kind: 'text', text: trail })
  }
  return out
}

/** One comment's range in a block's text: its ID and the plain text of its spans. */
export interface CommentRange { id: string; text: string }

/** The comments src names, in the order their first span appears. */
export function commentRanges(src: string): CommentRange[] {
  if (!src.includes('comment=')) return []
  let nodes: MNode[]
  try {
    nodes = parse(src)
  } catch {
    return []
  }
  const out: CommentRange[] = []
  const walkNodes = (ns: MNode[]) => {
    for (const n of ns) {
      if (n.kind === 'comment') {
        const text = plainOf(n.children ?? [])
        const found = out.find((r) => r.id === n.comment_id)
        if (found) found.text += text
        else out.push({ id: n.comment_id ?? '', text })
      }
      walkNodes(n.children ?? [])
    }
  }
  walkNodes(nodes)
  return out
}

function escapeText(s: string): string {
  let out = ''
  for (let i = 0; i < s.length; i++) {
    const c = s[i] as string
    switch (c) {
      case '\\':
        if (i + 1 >= s.length || isPunct(s[i + 1])) out += '\\'
        break
      case '*':
      case '`':
      case '[':
        out += '\\'
        break
      case '~':
        if (s[i + 1] === '~' || (i > 0 && s[i - 1] === '~')) out += '\\'
        break
      case '_':
        if (!(isAlnum(runeBefore(s, i)) && isAlnum(runeAt(s, i + 1)))) out += '\\'
        break
    }
    out += c
  }
  return out
}

export function render(nodes: MNode[]): string {
  let out = ''
  for (const n of nodes) {
    switch (n.kind) {
      case 'text':
        out += escapeText(n.text ?? '')
        break
      case 'code': {
        const t = n.text ?? ''
        let fence = '`'
        while (t.includes(fence)) fence += '`'
        const pad = t.startsWith('`') || t.endsWith('`') || (t.startsWith(' ') && t.endsWith(' ') && t.trim() !== '')
        out += fence + (pad ? ` ${t} ` : t) + fence
        break
      }
      case 'bold':
        out += `**${render(n.children ?? [])}**`
        break
      case 'italic':
        out += `*${render(n.children ?? [])}*`
        break
      case 'strike':
        out += `~~${render(n.children ?? [])}~~`
        break
      case 'link':
        out += `[${render(n.children ?? [])}](${(n.url ?? '').replaceAll(' ', '%20').replaceAll(')', '%29')})`
        break
      case 'span': {
        const cls = [n.color ? `.${n.color}` : '', n.bg ? `.bg-${n.bg}` : ''].filter(Boolean).join(' ')
        out += `[${render(n.children ?? [])}]{${cls}}`
        break
      }
      case 'comment':
        out += `[${render(n.children ?? [])}]{comment=${n.comment_id ?? ''}}`
        break
      case 'mention':
        out += `[@${(n.name ?? '').replace(/[\\[\]`]/g, (c) => `\\${c}`)}]{user=${n.user_id ?? ''}}`
        break
    }
  }
  return out
}

export function normalize(src: string): string {
  return render(parse(src))
}

export function plainText(src: string): string {
  let nodes: MNode[]
  try {
    nodes = parse(src)
  } catch {
    return src
  }
  return plainOf(nodes)
}

function plainOf(ns: MNode[]): string {
  return ns.map((n) => (n.kind === 'text' || n.kind === 'code' ? (n.text ?? '') : n.kind === 'mention' ? `@${n.name ?? ''}` : plainOf(n.children ?? []))).join('')
}

function unwrap(nodes: MNode[], keep: (n: MNode) => boolean): MNode[] {
  const out: MNode[] = []
  for (const n of nodes) {
    const children = n.children ? unwrap(n.children, keep) : undefined
    if (keep(n)) out.push(children ? { ...n, children } : n)
    else if (n.kind === 'mention') out.push({ kind: 'text', text: `@${n.name ?? ''}` })
    else out.push(...(children ?? []))
  }
  return out
}

/** src without its comment ranges, keeping their text (a copy carries no comments). Markup that does not parse is returned as is. */
export function withoutComments(src: string): string {
  if (!src.includes('comment=')) return src
  try {
    return render(normalizeNodes(merge(unwrap(parse(src), (n) => n.kind !== 'comment'))))
  } catch {
    return src
  }
}

/**
 * src as standard Markdown, for reading outside papers: colour spans and
 * comment ranges keep only their text and a mention becomes "@name".
 * Markup that does not parse is returned as is.
 */
export function standardMarkdown(src: string): string {
  try {
    return render(merge(unwrap(parse(src), (n) => n.kind !== 'comment' && n.kind !== 'span' && n.kind !== 'mention')))
  } catch {
    return src
  }
}
