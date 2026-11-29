import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import type { CommentSelector } from '../api/types'

// Comments on the text of an HTML document (docs/design.md "Comments in
// HTML"). People do not edit these documents, so a comment keeps a
// Selector (the text chosen, the text around it and where it started)
// instead of a span. A script put before the document's own finds the
// selection and the ranges in the shown text and highlights them with
// CSS.highlights, which leaves the document's DOM as it is. It talks to
// this page over a MessagePort it hands over in its first message, like
// papers.db; comment bodies and writers never enter the frame.

/** How many characters of text before and after the selection a Selector keeps. */
export const CONTEXT = 32
const MAX_EXACT_BYTES = 1024

/**
 * The shown text of a document: its text nodes under body in document
 * order, outside script, style, template and noscript. It also returns
 * where each node starts, to turn positions back into ranges.
 */
export function shownText(root: Node): { text: string; nodes: { node: Text; at: number }[] } {
  const skip = { SCRIPT: 1, STYLE: 1, TEMPLATE: 1, NOSCRIPT: 1 } as Record<string, number>
  const nodes: { node: Text; at: number }[] = []
  let text = ''
  const walk = (n: Node) => {
    if (n.nodeType === 3) {
      nodes.push({ node: n as Text, at: text.length })
      text += (n as Text).data
      return
    }
    if (n.nodeType === 1 && skip[(n as Element).nodeName.toUpperCase()]) return
    for (let c = n.firstChild; c; c = c.nextSibling) walk(c)
  }
  walk(root)
  return { text, nodes }
}

/**
 * Where a Selector's range starts in the shown text, or -1. Among the
 * places Exact appears, those with both the text before and after it
 * matching come first, then those with one; of several, the one nearest
 * Position. An empty Prefix (Suffix) stands for the start (end) of the text.
 * When neither side matches anywhere the range is not found: no guess.
 */
export function findSelector(text: string, s: { exact: string; prefix: string; suffix: string; position: number }): number {
  if (!s.exact) return -1
  const both: number[] = []
  const one: number[] = []
  for (let i = text.indexOf(s.exact); i >= 0; i = text.indexOf(s.exact, i + 1)) {
    const end = i + s.exact.length
    const pre = s.prefix ? i >= s.prefix.length && text.slice(i - s.prefix.length, i) === s.prefix : i === 0
    const suf = s.suffix ? text.slice(end, end + s.suffix.length) === s.suffix : end === text.length
    if (pre && suf) both.push(i)
    else if (pre || suf) one.push(i)
  }
  const found = both.length ? both : one
  let best = -1
  for (const i of found) if (best < 0 || Math.abs(i - s.position) < Math.abs(best - s.position)) best = i
  return best
}

/**
 * The script put first in a document that may be commented on. It keeps
 * the port in its closure. From the page it takes the open comments'
 * selectors, the selected one and the colours; it sends the selection, the
 * IDs it found, and the ID of a range pressed.
 */
export const COMMENT_SCRIPT = `<script>(function(){var c=new MessageChannel(),port=c.port1,want=[],active='',bg='',on='',timer=0,stimer=0,ranges=[];
var shown=${shownText.toString()};var find=${findSelector.toString()};
var sheet=null;try{sheet=new CSSStyleSheet();document.adoptedStyleSheets=document.adoptedStyleSheets.concat([sheet])}catch(e){sheet=null}
var hl=!!(window.CSS&&CSS.highlights&&window.Highlight);
function rangeOf(nodes,start,end){var r=document.createRange(),s=null,e=null;for(var i=0;i<nodes.length;i++){var n=nodes[i],len=n.node.data.length;if(!s&&start<=n.at+len){s=n;r.setStart(n.node,start-n.at)}if(end<=n.at+len){e=n;r.setEnd(n.node,end-n.at);break}}return s&&e?r:null}
function posOf(nodes,node,off){for(var i=0;i<nodes.length;i++)if(nodes[i].node===node)return nodes[i].at+off;return -1}
function paint(){if(!document.body)return;var s=shown(document.body),found={},a=hl?new Highlight():null,b=hl?new Highlight():null;ranges=[];
want.forEach(function(w){var p=find(s.text,w.selector);found[w.id]=p>=0;if(p<0)return;var r=rangeOf(s.nodes,p,p+w.selector.exact.length);if(!r)return;ranges.push({id:w.id,r:r});if(hl)(w.id===active?b:a).add(r)});
if(hl){CSS.highlights.set('papers-comment',a);CSS.highlights.set('papers-comment-on',b)}
if(sheet)try{sheet.replaceSync('::highlight(papers-comment){background-color:'+bg+'}::highlight(papers-comment-on){background-color:'+on+'}')}catch(e){}
port.postMessage({found:found})}
function later(){clearTimeout(timer);timer=setTimeout(paint,500)}
new MutationObserver(later).observe(document,{subtree:true,childList:true,characterData:true});
port.onmessage=function(m){var d=m.data||{};if(!d.comments)return;want=d.comments;active=d.active||'';bg=String(d.bg||'');on=String(d.on||'');paint()};
function report(){var sel=getSelection();if(!sel||sel.rangeCount===0||sel.isCollapsed||!document.body){port.postMessage({selection:null});return}
var r=sel.getRangeAt(0),s=shown(document.body),start=posOf(s.nodes,r.startContainer,r.startOffset),end=posOf(s.nodes,r.endContainer,r.endOffset);
if(start<0||end<=start){port.postMessage({selection:null});return}var exact=s.text.slice(start,end);if(!exact.trim()){port.postMessage({selection:null});return}
var b=r.getBoundingClientRect();port.postMessage({selection:{exact:exact,prefix:s.text.slice(Math.max(0,start-${CONTEXT}),start),suffix:s.text.slice(end,end+${CONTEXT}),position:start,rect:{x:b.left,y:b.top,w:b.width,h:b.height}}})}
document.addEventListener('selectionchange',function(){clearTimeout(stimer);stimer=setTimeout(report,250)});
document.addEventListener('click',function(e){if(!ranges.length)return;for(var i=0;i<ranges.length;i++){var rs=ranges[i].r.getClientRects();for(var j=0;j<rs.length;j++){var q=rs[j];if(e.clientX>=q.left&&e.clientX<=q.right&&e.clientY>=q.top&&e.clientY<=q.bottom){port.postMessage({pick:ranges[i].id});return}}}});
parent.postMessage({papersComment:'hello'},'*',[c.port2])})()</script>`

/** A selection the frame reported, with its rectangle in the frame. */
export interface FrameSelection extends CommentSelector {
  rect: { x: number; y: number; w: number; h: number }
}

const utf8 = (s: string) => new TextEncoder().encode(s).length

/** A selection message from the frame, if it is well formed. */
export function acceptSelection(data: unknown): FrameSelection | null {
  if (!data || typeof data !== 'object') return null
  const s = data as Partial<FrameSelection>
  const r = s.rect
  if (typeof s.exact !== 'string' || typeof s.prefix !== 'string' || typeof s.suffix !== 'string' || typeof s.position !== 'number') return null
  if (!r || ![r.x, r.y, r.w, r.h].every((v) => typeof v === 'number' && Number.isFinite(v))) return null
  if (!Number.isInteger(s.position) || s.position < 0 || s.exact.trim() === '' || utf8(s.exact) > MAX_EXACT_BYTES) return null
  if ([...s.prefix].length > CONTEXT || [...s.suffix].length > CONTEXT) return null
  return { exact: s.exact, prefix: s.prefix, suffix: s.suffix, position: s.position, rect: { x: r.x, y: r.y, w: r.w, h: r.h } }
}

/** What a frame shows of comments, and what it reports. */
export interface FrameComments {
  /** The open comments on this document's text. */
  list: { id: string; selector: CommentSelector }[]
  active: string | null
  /** Whether new comments may be written (the Comment button). */
  canWrite: boolean
  onComment: (s: CommentSelector) => void
  onPick: (id: string) => void
  onFound: (found: Record<string, boolean>) => void
}

const cssVar = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim()

/**
 * Connects a frame that runs COMMENT_SCRIPT: sends it the comments to
 * highlight and returns the selection it reports (in page coordinates).
 */
export function useFrameComments(ref: RefObject<HTMLIFrameElement | null>, comments: FrameComments | undefined): { selection: FrameSelection | null; clear: () => void } {
  const [selection, setSelection] = useState<FrameSelection | null>(null)
  const port = useRef<MessagePort | null>(null)
  const cb = useRef(comments)
  cb.current = comments
  const send = useCallback(() => {
    const c = cb.current
    if (!port.current || !c) return
    port.current.postMessage({ comments: c.list, active: c.active ?? '', bg: cssVar('--comment-bg'), on: cssVar('--comment-bg-on') })
  }, [])
  const enabled = !!comments
  useEffect(() => {
    if (!enabled) return
    const onMessage = (e: MessageEvent) => {
      if (!ref.current || e.source !== ref.current.contentWindow) return
      const d = e.data as { papersComment?: unknown } | null
      const p = e.ports[0]
      if (d?.papersComment !== 'hello' || !p) return
      port.current?.close()
      port.current = p
      p.onmessage = (m: MessageEvent) => {
        const msg = m.data as { selection?: unknown; pick?: unknown; found?: unknown } | null
        if (!msg || typeof msg !== 'object') return
        if ('selection' in msg) {
          const s = msg.selection === null ? null : acceptSelection(msg.selection)
          const box = ref.current?.getBoundingClientRect()
          setSelection(s && box ? { ...s, rect: { ...s.rect, x: s.rect.x + box.left, y: s.rect.y + box.top } } : null)
        } else if (typeof msg.pick === 'string') {
          const id = msg.pick
          if (cb.current?.list.some((c) => c.id === id)) cb.current.onPick(id)
        } else if (msg.found && typeof msg.found === 'object') {
          const found: Record<string, boolean> = {}
          for (const [k, v] of Object.entries(msg.found as Record<string, unknown>)) if (cb.current?.list.some((c) => c.id === k)) found[k] = v === true
          cb.current?.onFound(found)
        }
      }
      send()
    }
    window.addEventListener('message', onMessage)
    return () => {
      window.removeEventListener('message', onMessage)
      port.current?.close()
      port.current = null
    }
  }, [enabled, ref, send])
  const key = comments ? JSON.stringify([comments.list, comments.active]) : ''
  useEffect(() => { send() }, [key, send])
  // A theme change repaints with the other colours.
  useEffect(() => {
    if (!enabled) return
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)')
    const obs = new MutationObserver(send)
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    mq?.addEventListener?.('change', send)
    return () => {
      obs.disconnect()
      mq?.removeEventListener?.('change', send)
    }
  }, [enabled, send])
  return { selection, clear: () => setSelection(null) }
}

/** The Selector of a reported selection (without its rectangle). */
export function selectorOf(s: FrameSelection): CommentSelector {
  return { exact: s.exact, prefix: s.prefix, suffix: s.suffix, position: s.position }
}
