import type { Editor as TiptapEditor } from '@tiptap/core'
import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { rememberKind } from '../api/kinds'
import { api } from '../api/client'
import { editorsOf, type PaperState } from '../api/paperState'
import type { Block, BlockProps, BlockType } from '../api/types'
import { useTranslation } from '../i18n'
import { plainText } from '../markup/markup'
import { actorColor, actorName, actorShort } from '../utils/actors'
import { renderMarkup, safeHref, type CommentMarks } from '../utils/inline'
import type { FrameComments } from './frameComment'
import { TEXT_TYPES } from './blockTypes'
import { backgroundOf } from './background'
import { ConflictPanel, type ConflictChoice, type ConflictState } from './ConflictPanel'
import { Editor } from './Editor'
import { Mermaid } from './Mermaid'
import { RichEditor, type Caret, type CommentDraft, type Slash } from './RichEditor'
import { DatabaseLine } from './DatabaseLine'
import { RichFrame, frameTitle } from './RichFrame'
import { gapBetween } from './spacing'
import { TableBlock } from './TableBlock'
import { DEFAULT_ICONS, paperIcon } from '../utils/icon'
import { NO_AUTOFILL } from '../utils/autofill'

export interface EditingState {
  id: string
  draft: string
  type: BlockType
  props: BlockProps
  /** The block revision the edit is based on; sent as base_rev. */
  base: number
  /** The block's contents at that revision, to tell whether the draft changed. */
  orig: { content: string; type: BlockType; props: BlockProps }
  textChanged: boolean
  /** One editing session: its saves are undone together. */
  session: string
  caret: Caret
}

export type Mark = 'added' | 'changed' | 'removed'

export interface BlockActions {
  startEdit: (b: Block, caret?: Caret) => void
  setDraft: (text: string, changed: boolean) => void
  setDraftProps: (props: BlockProps) => void
  /** Ends the edit; with a block ID, only if that block is the one being edited. */
  finishEdit: (block?: string) => void
  split: (before: string, after: string) => void
  join: (text: string) => void
  arrowOut: (dir: 'up' | 'down') => void
  indent: (shift: boolean) => void
  pasteLines: (lines: string[]) => void
  /** Text copied as blocks in papers: pastes those blocks and answers true. */
  pasteBlocks: (text: string) => boolean
  pasteImage: (file: File) => void
  pickImage: (b: Block) => void
  run: (ops: import('../api/types').Op[]) => Promise<boolean>
  openBlockMenu: (b: Block, anchor: HTMLElement) => void
  startDrag: (e: React.PointerEvent, b: Block) => void
  resolveConflict: (choice: ConflictChoice) => void
  slash: (s: Slash | null) => void
  slashKey: (key: 'ArrowUp' | 'ArrowDown' | 'Enter' | 'Escape') => boolean
  setField: (b: Block, name: string, value: string) => void
  select: (id: string | null) => void
  emojiMenu: (b: Block, anchor: HTMLElement) => void
  onEditor: (ed: TiptapEditor | null) => void
  deleteRow: (table: Block, rowId: string) => void
  deleteCol: (table: Block, colId: string) => void
  /**
   * Sets the background of the blocks (one block, or a row or column of
   * cells) in one batch; undefined removes it. The block being edited takes
   * it through the edit when it is the only one; a row or column holding it
   * ends that edit first. Settles once the colours are sent.
   */
  setBackground: (blocks: Block[], colour: import('../markup/markup').PaletteColor | undefined) => Promise<void>
  /** The latest state, for reading a block right after a write. */
  current: () => PaperState | undefined
}

/** How blocks show comments (D25); none in a version. */
export interface BlockComments {
  marks: CommentMarks
  /** Open comments per block (a table's include its cells'). */
  counts: Map<string, number>
  /** The block whose selected text a comment is being written on, shown with that range. */
  draft: { blockId: string; content: string } | null
  /** The count beside a block opens its comments. */
  onBadge: (blockId: string) => void
  /** The toolbar's Comment in the block being edited (null where comments cannot be written). */
  onDraft: ((b: Block, d: CommentDraft) => void) | null
  /** Comments on the text of an html or svg block. */
  frame: (b: Block) => FrameComments | undefined
  /** The block a version link points to (shown as selected). */
  focus?: string
}

export interface BlockContext {
  ws: string
  state: PaperState
  canEdit: boolean
  /**
   * The paper takes writes now (the current state, not in the trash or
   * moving), whatever the workspace lets the user write: connected HTML
   * reads its databases then, and the server refuses writes not allowed.
   */
  connected: boolean
  editing: EditingState | null
  conflict: ConflictState | null
  recent: Set<string>
  numbers: Map<string, number>
  /** The selected top-level blocks. */
  selected: Set<string>
  menuFor: string | null
  marks?: Map<string, Mark>
  slashOpen: boolean
  /** Whether the workspace lets AI-authored HTML load from other hosts. */
  external: boolean
  /** An earlier version is shown: HTML is not connected to its databases. */
  version?: boolean
  comments?: BlockComments
  actions: BlockActions
}

function placeholderFor(type: BlockType, t: ReturnType<typeof useTranslation>['t']): string {
  switch (type) {
    case 'heading': return t('headingPlaceholder')
    case 'bulleted_list_item': case 'numbered_list_item': return t('listPlaceholder')
    case 'todo': return t('todoPlaceholder')
    case 'quote': return t('quotePlaceholder')
    default: return t('blockPlaceholder')
  }
}

function kindClass(type: BlockType, props: BlockProps): string {
  return type === 'heading' ? `t-heading${Math.min(Math.max(props.level ?? 1, 1), 3)}` : `t-${type}`
}

function ChildCard({ block, ctx }: { block: Block; ctx: BlockContext }) {
  const { t } = useTranslation()
  const ref = ctx.state.children.get(block.props.paper_id ?? '')
  if (!ref) return <div className="child arch"><span className="pi" aria-hidden>{DEFAULT_ICONS.blocks}</span><span className="ct"><span className="cn">{t('childHidden')}</span></span></div>
  const db = ref.kind === 'database'
  const status = ref.version_number > 0 ? `v${ref.version_number}` : t('draft')
  const html = ref.kind === 'html'
  return (
    <Link className={`child${ref.status === 'archived' ? ' arch' : ''}`} to={`/ws/${ctx.ws}/p/${ref.id}`} onClick={(e) => { e.stopPropagation(); rememberKind(ref.id, ref.kind) }}>
      <span className="pi" aria-hidden>{paperIcon(ref)}</span>
      <span className="ct">
        <span className="cn">{ref.title || t(db ? 'untitledDatabase' : 'untitled')}</span>
        {db
          ? <span className="cs">{ref.status === 'archived' ? t('archived') : ''}</span>
          : <span className="cs">{[html ? t('htmlBadge') : null, status, ref.status === 'archived' ? t('archived') : null].filter(Boolean).join(' · ')}</span>}
      </span>
      {db && <span className="kbadge">{t('database')}</span>}
      <span className="go" aria-hidden>→</span>
    </Link>
  )
}

function ImageView({ block, ctx, caption }: { block: Block; ctx: BlockContext; caption: ReactNode }) {
  const { t } = useTranslation()
  const props = ctx.editing?.id === block.id ? ctx.editing.props : block.props
  const src = props.attachment_id ? api.attachmentURL(ctx.ws, block.paper_id, props.attachment_id) : safeHref(props.url ?? '')
  return (
    <div className="img">
      <figure>
        {src
          ? <img src={src} alt={plainText(block.content) || t('typeImage')} loading="lazy" referrerPolicy="no-referrer" />
          : (
            <button type="button" className="empty" style={{ width: '100%', border: 'var(--hair) dashed var(--line-2)', borderRadius: 'var(--r-md)', padding: 'var(--sp-8)' }}
              disabled={!ctx.canEdit} onClick={(e) => { e.stopPropagation(); ctx.actions.pickImage(block) }}>🖼 {t('pickImage')}</button>
          )}
        <figcaption>{caption}</figcaption>
      </figure>
    </div>
  )
}

/** The text of a block, shown or edited in place. */
function TextBody({ block, ctx }: { block: Block; ctx: BlockContext }) {
  const { t } = useTranslation()
  const ed = ctx.editing?.id === block.id ? ctx.editing : null
  const type = ed?.type ?? block.type
  const props = ed?.props ?? block.props
  const cm = ctx.comments
  const shownContent = cm?.draft?.blockId === block.id ? cm.draft.content : block.content
  const content = ed ? null : (shownContent ? renderMarkup(shownContent, cm?.marks) : null)
  const text = ed ? (
    <RichEditor
      value={ed.draft}
      caret={ed.caret}
      placeholder={type === 'image' ? t('captionPlaceholder') : placeholderFor(type, t)}
      onChange={ctx.actions.setDraft}
      onBlur={() => ctx.actions.finishEdit(block.id)}
      onSlash={type === 'paragraph' ? ctx.actions.slash : undefined}
      onEditor={ctx.actions.onEditor}
      keys={{
        onEscape: () => ctx.actions.finishEdit(block.id),
        onSplit: type === 'image' ? undefined : ctx.actions.split,
        onJoin: type === 'image' ? undefined : ctx.actions.join,
        onArrowOut: ctx.actions.arrowOut,
        onTab: ['bulleted_list_item', 'numbered_list_item', 'todo'].includes(type) ? ctx.actions.indent : undefined,
        slashKey: ctx.slashOpen ? ctx.actions.slashKey : undefined,
      }}
      onPasteText={type === 'image' ? undefined : ctx.actions.pasteLines}
      onPasteBlocks={type === 'image' ? undefined : ctx.actions.pasteBlocks}
      onPasteImage={ctx.actions.pasteImage}
      onComment={cm?.onDraft ? (d) => cm.onDraft?.(block, d) : undefined}
      commentOpen={cm ? (id) => cm.marks.open.has(id) : undefined}
    />
  ) : (
    <div className="txt" onMouseDown={(e) => {
      if (!ctx.canEdit || e.button !== 0 || (e.target as HTMLElement).closest('a, .mention')) return
      e.preventDefault()
      ctx.actions.startEdit(block, { x: e.clientX, y: e.clientY })
    }}>{content}</div>
  )
  // One structure for every text kind, so the editor is not remounted (and
  // keeps the caret and what is being typed) when "- " turns a block into a list.
  const list = type === 'bulleted_list_item' || type === 'numbered_list_item' || type === 'todo'
  if (type === 'image') return <ImageView block={block} ctx={ctx} caption={text} />
  const marker = list
    ? (type === 'todo'
      ? <input type="checkbox" className="cb" aria-label={t('typeTodo')} checked={!!props.checked} disabled={!ctx.canEdit}
          onChange={(e) => void ctx.actions.run([{ op: 'update', block_id: block.id, props: { ...block.props, checked: e.target.checked }, base_rev: block.rev }])} />
      : <span className={type === 'numbered_list_item' ? 'mk num' : 'mk bul'}>{type === 'numbered_list_item' ? `${(props.indent ?? 0) % 2 ? String.fromCharCode(96 + (ctx.numbers.get(block.id) ?? 1)) : ctx.numbers.get(block.id) ?? 1}.` : ['•', '◦', '▪'][(props.indent ?? 0) % 3]}</span>)
    : type === 'callout'
      ? <button type="button" className="emo" aria-label={t('typeCallout')} disabled={!ctx.canEdit} onClick={(e) => { e.stopPropagation(); ctx.actions.emojiMenu(block, e.currentTarget) }}>{props.icon || '💡'}</button>
      : null
  return (
    <div className={list ? 'li' : type === 'callout' ? 'callout' : 'tb-plain'} style={list ? { ['--ind' as string]: props.indent ?? 0 } : undefined}>
      {marker}
      <div className="grow">{text}</div>
    </div>
  )
}

function CodeBody({ block, ctx }: { block: Block; ctx: BlockContext }) {
  const { t } = useTranslation()
  const ed = ctx.editing?.id === block.id ? ctx.editing : null
  return (
    <div className="code">
      <div className="bar">
        {ed
          ? <input {...NO_AUTOFILL} value={ed.props.language ?? ''} placeholder={t('codeLanguage')} aria-label={t('codeLanguage')} onMouseDown={(e) => e.stopPropagation()}
              onChange={(e) => ctx.actions.setDraftProps({ ...ed.props, language: e.target.value })} />
          : <span>{block.props.language || ' '}</span>}
        <button type="button" className="btn ghost sm" onMouseDown={(e) => e.preventDefault()} onClick={(e) => { e.stopPropagation(); void navigator.clipboard?.writeText(block.content).catch(() => undefined) }}>{t('copy')}</button>
      </div>
      {ed
        ? <Editor value={ed.draft} label={t('codeText')} onChange={(v) => ctx.actions.setDraft(v, v !== ed.orig.content)} onBlur={() => ctx.actions.finishEdit(block.id)}
            keys={{ onEscape: () => ctx.actions.finishEdit(block.id), multiline: true }} />
        : <pre onMouseDown={(e) => { if (ctx.canEdit && e.button === 0) { e.preventDefault(); ctx.actions.startEdit(block, 'end') } }}><code>{block.content}</code></pre>}
    </div>
  )
}

function Body({ block, ctx }: { block: Block; ctx: BlockContext }) {
  // The block being edited shows the edit's type, which changes before its write is answered.
  const type = ctx.editing?.id === block.id ? ctx.editing.type : block.type
  if (TEXT_TYPES.has(type) || block.type === 'image') return <TextBody block={block} ctx={ctx} />
  if (type === 'code') return <CodeBody block={block} ctx={ctx} />
  switch (block.type) {
    case 'code':
      return <CodeBody block={block} ctx={ctx} />
    case 'divider':
      return <div className="divider" onClick={() => ctx.actions.select(block.id)}><hr /></div>
    case 'paper':
      return <ChildCard block={block} ctx={ctx} />
    case 'table':
      return <TableBlock block={block} ctx={ctx} />
    case 'html':
    case 'svg': {
      const title = frameTitle(block.content)
      return (
        <div className="rich">
          {title && <div className="bar">{title}</div>}
          <RichFrame kind={block.type} content={block.content} height={block.props.height} title={title ?? actorName(block.created_by)}
            fields={block.props.fields} onField={ctx.canEdit ? (name, value) => ctx.actions.setField(block, name, value) : undefined} external={ctx.external}
            ws={ctx.ws} databases={block.type === 'html' ? block.props.databases : undefined} connect={ctx.connected} comments={ctx.comments?.frame(block)} />
          {block.type === 'html' && !!block.props.databases?.length && (
            <DatabaseLine ws={ctx.ws} links={block.props.databases} of="block" connected={ctx.connected} version={ctx.version} />
          )}
        </div>
      )
    }
    case 'mermaid':
      return <div className="rich"><Mermaid source={block.content} /></div>
    default:
      return <div className="txt">{renderMarkup(block.content, ctx.comments?.marks)}</div>
  }
}

export function BlockView({ block, prev, ctx }: { block: Block; prev?: Block; ctx: BlockContext }) {
  const { t } = useTranslation()
  const editing = ctx.editing?.id === block.id
  const type = editing && ctx.editing ? ctx.editing.type : block.type
  const props = editing && ctx.editing ? ctx.editing.props : block.props
  const others = editorsOf(ctx.state, block.id)
  const mark = ctx.marks?.get(block.id)
  const classes = ['blk', kindClass(type, props), `gap-${gapBetween(prev, { type, props })}`]
  if (editing) classes.push('editing')
  if (ctx.recent.has(block.id)) classes.push('flash')
  if (others.length) classes.push('pres')
  if (ctx.selected.has(block.id)) classes.push('sel')
  if (ctx.menuFor === block.id) classes.push('menu-open')
  if (block.id.startsWith('tmp:')) classes.push('pending')
  if (mark) classes.push(`mark-${mark}`)
  if (props.checked && type === 'todo') classes.push('todo-done')
  if (ctx.comments?.focus === block.id) classes.push('cfocus')
  const bg = backgroundOf(type, props)
  if (bg) classes.push('has-bg', `bg-${bg}`)
  const presenter = others[0]
  const count = ctx.comments?.counts.get(block.id) ?? 0
  return (
    <div className={classes.join(' ')} data-block-id={block.id} style={presenter ? { ['--pc' as string]: actorColor(presenter) } : undefined}
      tabIndex={ctx.selected.has(block.id) ? -1 : undefined}>
      <div className="g">
        {ctx.canEdit && !mark && (
          <button type="button" className="hdl" aria-label={t('blockMenu')} title={t('blockMenu')}
            onPointerDown={(e) => ctx.actions.startDrag(e, block)}>⋮⋮</button>
        )}
      </div>
      <div className="bd">
        <Body block={block} ctx={ctx} />
        {count > 0 && (
          <button type="button" className="cbadge" aria-label={`${t('comments')} ${count}`} onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => { e.stopPropagation(); ctx.comments?.onBadge(block.id) }}><span aria-hidden>💬</span> {count}</button>
        )}
        {presenter && <span className="ptag">{presenter.kind === 'agent' ? '✦ ' : ''}{t('editing', { name: actorShort(presenter) })}</span>}
        {editing && ctx.conflict && ctx.conflict.blockId === block.id && <ConflictPanel conflict={ctx.conflict} onChoose={ctx.actions.resolveConflict} />}
      </div>
    </div>
  )
}
