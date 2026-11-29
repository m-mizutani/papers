import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { isOpen, type Thread } from '../api/comments'
import type { Actor, Block, Comment, Me, Op } from '../api/types'
import { ago, tParts, useTranslation } from '../i18n'
import { commentRanges, plainText } from '../markup/markup'
import { actorColor, initials } from '../utils/actors'
import { renderMarkup } from '../utils/inline'
import { MOD_LABEL } from '../utils/keyboard'
import { RichEditor } from './RichEditor'
import { ActorMention } from './UserMention'

export type CommentsTab = 'open' | 'resolved' | 'deleted'

/** What a comment being written belongs to (S2, S7, S11). */
export interface CommentTarget {
  blockId: string
  /** The plain text of the range; empty for the whole block or page. */
  quote: string
  /** The whole document of an HTML paper. */
  page?: boolean
}

const QUOTE_MAX = 80

/** The plain text a thread quotes: its range now, or the start of its block. */
function quoteOf(t: Thread, block: Block | undefined): string {
  if (t.place === 'range' && block) return commentRanges(block.content).find((r) => r.id === t.first.id)?.text ?? t.first.quote ?? ''
  return t.first.quote ?? ''
}

function blockStart(block: Block | undefined): string {
  if (!block) return ''
  const text = block.type === 'code' || block.type === 'mermaid' ? block.content : ['html', 'svg', 'html_page'].includes(block.type) ? '' : plainText(block.content)
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length > QUOTE_MAX ? `${one.slice(0, QUOTE_MAX)}…` : one
}

const mineOf = (c: Comment, me: Me) => c.created_by.user_id === me.user.id

/**
 * Comment text being written: the rich editor with mentions (Enter makes a
 * line break, Mod+Enter posts, Escape cancels).
 */
export function CommentComposer({ initial = '', submitLabel, onSubmit, onCancel, placeholder, label }: {
  initial?: string
  submitLabel: string
  /** Resolves to whether it was posted; the text stays when it was not. */
  onSubmit: (body: string) => Promise<boolean>
  onCancel: () => void
  placeholder?: string
  label: string
}) {
  const { t } = useTranslation()
  const [body, setBody] = useState(initial)
  const [busy, setBusy] = useState(false)
  const empty = plainText(body).trim() === ''
  const submit = async () => {
    if (empty || busy) return
    setBusy(true)
    const ok = await onSubmit(body).catch(() => false)
    setBusy(false)
    if (ok) setBody('')
  }
  return (
    <>
      <div className="cinput">
        <RichEditor value={initial} caret="end" placeholder={placeholder} label={label} onChange={(m) => setBody(m)} onBlur={() => undefined}
          keys={{ multiline: true, onEscape: onCancel, onSubmit: () => void submit() }} />
      </div>
      <div className="cbtns">
        <span className="hint">{t('commentPostHint', { mod: MOD_LABEL })}</span>
        <button type="button" className="btn sm" onClick={onCancel}>{t('cancel')}</button>
        <button type="button" className="btn sm primary" disabled={empty || busy} onClick={() => void submit()}>{submitLabel}</button>
      </div>
    </>
  )
}

function Face({ actor }: { actor: Actor }) {
  return <span className="cface" style={{ background: actorColor(actor) }} aria-hidden>{actor.kind === 'agent' ? '✦' : initials(actor.name)}</span>
}

function OneComment({ c, me, canWrite, run, onEdited }: { c: Comment; me: Me; canWrite: boolean; run: (ops: Op[]) => Promise<boolean>; onEdited?: () => void }) {
  const { t } = useTranslation()
  const [editing, setEditing] = useState(false)
  // resolving changes updated_at too, so only a later change counts as an edit
  const edited = c.updated_at !== c.created_at && c.updated_at !== c.resolved_at
  const mine = canWrite && mineOf(c, me)
  return (
    <div className="cc" data-comment={c.id}>
      <Face actor={c.created_by} />
      <div>
        <div className="who">
          <ActorMention actor={c.created_by} />
          <span className="t">{ago(c.created_at)}{edited ? ` · ${t('commentEdited')}` : ''}</span>
          {mine && c.reply_to && !editing && (
            <>
              <button type="button" className="linkbtn" onClick={() => setEditing(true)}>{t('commentEdit')}</button>
              <button type="button" className="linkbtn" onClick={() => void run([{ op: 'delete_comment', comment_id: c.id }])}>{t('commentDelete')}</button>
            </>
          )}
        </div>
        {editing
          ? <CommentComposer initial={c.body} label={t('commentEdit')} submitLabel={t('save')} onCancel={() => setEditing(false)}
              onSubmit={async (body) => {
                const ok = await run([{ op: 'update_comment', comment_id: c.id, body }])
                if (ok) setEditing(false)
                onEdited?.()
                return ok
              }} />
          : <p className="cbody">{renderMarkup(c.body)}</p>}
      </div>
    </div>
  )
}

function ThreadCard({ thread, block, base, active, me, canWrite, html, onSelect, run }: {
  thread: Thread
  block: Block | undefined
  base: string
  active: boolean
  me: Me
  canWrite: boolean
  /** For a range in an HTML document: whether the frame found it (undefined while unknown). */
  html: boolean | undefined
  onSelect: () => void
  run: (ops: Op[]) => Promise<boolean>
}) {
  const { t } = useTranslation()
  const [replying, setReplying] = useState(false)
  const [editingFirst, setEditingFirst] = useState(false)
  const { first, replies, place } = thread
  const resolved = !!first.resolved_at
  const gone = place === 'removed' || (place === 'html' && html === false)
  const quote = quoteOf(thread, block)
  const page = block?.type === 'html_page'
  const mine = canWrite && mineOf(first, me)
  let head
  if (place === 'block_deleted') {
    head = (
      <>
        <div className="cq gone">
          <span className="lbl">
            {t('deletedBlock')}
            {first.version ? <> · <Link className="linkbtn" to={`${base}/v/${first.version}#${first.block_id ?? ''}`}>{t('viewInVersion', { n: first.version })}</Link></> : null}
          </span>
          {first.block_text}
        </div>
        {first.quote && <div className="cq"><span className="lbl">{t('commentedText')}</span>{first.quote}</div>}
      </>
    )
  } else if (gone) {
    head = <button type="button" className="cq gone" onClick={onSelect}><span className="lbl">{place === 'html' ? t('commentNotFound') : t('commentRemoved')}</span><s>{first.quote}</s></button>
  } else if (place === 'block') {
    head = <button type="button" className="cq" onClick={onSelect}><span className="lbl">{page ? t('wholePage') : t('wholeBlock')}</span>{blockStart(block)}</button>
  } else {
    head = <button type="button" className="cq" onClick={onSelect}>{quote}</button>
  }
  return (
    <div className={`cth${active ? ' on' : ''}${resolved ? ' res' : ''}`} data-thread={first.id}>
      {head}
      {editingFirst
        ? <OneCommentEditor c={first} run={run} onDone={() => setEditingFirst(false)} />
        : <OneComment c={first} me={me} canWrite={canWrite} run={run} />}
      {replies.map((r) => <OneComment key={r.id} c={r} me={me} canWrite={canWrite} run={run} />)}
      {canWrite && !resolved && (replying
        ? <CommentComposer label={t('replyPlaceholder')} placeholder={t('replyPlaceholder')} submitLabel={t('comment')} onCancel={() => setReplying(false)}
            onSubmit={async (body) => {
              const ok = await run([{ op: 'insert_comment', reply_to: first.id, body }])
              if (ok) setReplying(false)
              return ok
            }} />
        : <button type="button" className="creply" onClick={() => setReplying(true)}>{t('replyPlaceholder')}</button>)}
      <div className="cacts">
        {resolved && first.resolved_by && <span>{tParts('resolvedBy', { name: <ActorMention actor={first.resolved_by} />, when: ago(first.resolved_at) })}</span>}
        {canWrite && (resolved
          ? <button type="button" className="linkbtn main" onClick={() => void run([{ op: 'resolve_comment', comment_id: first.id, resolved: false }])}>{t('reopen')}</button>
          : <button type="button" className="linkbtn main" onClick={() => void run([{ op: 'resolve_comment', comment_id: first.id, resolved: true }])}>{t('resolve')}</button>)}
        {mine && !editingFirst && <button type="button" className="linkbtn sub" onClick={() => setEditingFirst(true)}>{t('commentEdit')}</button>}
        {mine && <button type="button" className="linkbtn sub" onClick={() => void run([{ op: 'delete_comment', comment_id: first.id }])}>{t('commentDelete')}</button>}
      </div>
    </div>
  )
}

function OneCommentEditor({ c, run, onDone }: { c: Comment; run: (ops: Op[]) => Promise<boolean>; onDone: () => void }) {
  const { t } = useTranslation()
  return (
    <div className="cc">
      <Face actor={c.created_by} />
      <div>
        <div className="who"><ActorMention actor={c.created_by} /></div>
        <CommentComposer initial={c.body} label={t('commentEdit')} submitLabel={t('save')} onCancel={onDone}
          onSubmit={async (body) => {
            const ok = await run([{ op: 'update_comment', comment_id: c.id, body }])
            if (ok) onDone()
            return ok
          }} />
      </div>
    </div>
  )
}

/** The comments of a paper (S4–S6, S10), in the drawer's place. */
export function CommentsDrawer({ threads, failed, onRetry, blocks, base, tab, onTab, active, onSelect, target, onPost, onCancel, me, canWrite, run, htmlFound, onClose }: {
  /** null while loading. */
  threads: Thread[] | null
  failed: boolean
  onRetry: () => void
  blocks: Map<string, Block>
  /** /ws/{ws}/p/{id} */
  base: string
  tab: CommentsTab
  onTab: (t: CommentsTab) => void
  active: string | null
  onSelect: (id: string) => void
  /** The comment being written, if any. */
  target: CommentTarget | null
  onPost: (body: string) => Promise<boolean>
  onCancel: () => void
  me: Me
  canWrite: boolean
  run: (ops: Op[]) => Promise<boolean>
  /** Ranges in HTML documents: whether their frame found them. */
  htmlFound: Map<string, boolean>
  onClose: () => void
}) {
  const { t } = useTranslation()
  const shown = (threads ?? []).filter((th) => (tab === 'deleted' ? th.place === 'block_deleted' : th.place !== 'block_deleted' && (tab === 'open') === isOpen(th)))
  const empty = tab === 'open' ? t('noComments') : tab === 'resolved' ? t('noResolvedComments') : t('noDeletedComments')
  const targetBlock = target ? blocks.get(target.blockId) : undefined
  // the chosen comment comes into view in the list
  useEffect(() => {
    if (active) document.querySelector(`.cdr-b [data-thread="${active}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [active, tab])
  return (
    <aside className="drawer" aria-label={t('comments')}>
      <div className="dr-h cdr-h">
        <span>{t('comments')}</span>
        <span className="sp" />
        <span className="seg" role="group">
          {(['open', 'resolved', 'deleted'] as const).map((k) => (
            <button key={k} type="button" className={tab === k ? 'on' : ''} aria-pressed={tab === k} onClick={() => onTab(k)}>
              {k === 'open' ? t('commentsOpen') : k === 'resolved' ? t('commentsResolved') : t('commentsDeleted')}
            </button>
          ))}
        </span>
        <button type="button" className="iconbtn" aria-label={t('close')} onClick={onClose}>✕</button>
      </div>
      <div className="dr-b cdr-b">
        {target && (
          <div className="cth comp">
            {target.quote
              ? <div className="cq">{target.quote}</div>
              : <div className="cq"><span className="lbl">{target.page ? t('wholePage') : t('wholeBlock')}</span>{blockStart(targetBlock)}</div>}
            <CommentComposer key={`${target.blockId}:${target.quote}`} label={t('comments')} submitLabel={t('comment')} onSubmit={onPost} onCancel={onCancel} />
          </div>
        )}
        {failed && <div className="cerr" role="alert">{t('commentsFailed')} <button type="button" className="linkbtn" onClick={onRetry}>{t('retry')}</button></div>}
        {!failed && threads === null && (
          <div aria-busy="true"><div className="skel" style={{ width: '60%' }} /><div className="skel" /><div className="skel" style={{ width: '80%' }} /></div>
        )}
        {!failed && threads !== null && shown.length === 0 && !target && <div className="cempty">{empty}</div>}
        {shown.map((th) => (
          <ThreadCard key={th.first.id} thread={th} block={blocks.get(th.first.block_id ?? '')} base={base} active={active === th.first.id} me={me} canWrite={canWrite}
            html={htmlFound.get(th.first.id)} onSelect={() => onSelect(th.first.id)} run={run} />
        ))}
      </div>
    </aside>
  )
}
