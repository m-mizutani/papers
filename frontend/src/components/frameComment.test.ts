import { describe, expect, it } from 'vitest'
import { acceptSelection, COMMENT_SCRIPT, findSelector, shownText } from './frameComment'
import { buildPageDoc } from './HtmlPage'
import { buildSrcDoc } from './RichFrame'

const body = (html: string) => {
  const doc = new DOMParser().parseFromString(`<!doctype html><html><head><style>p{color:red}</style></head><body>${html}</body></html>`, 'text/html')
  return doc.body
}

/** The Selector a selection from start to end would make (as the frame script does). */
const selectorAt = (text: string, start: number, end: number) => ({
  exact: text.slice(start, end), prefix: text.slice(Math.max(0, start - 32), start), suffix: text.slice(end, end + 32), position: start,
})

describe('shownText and findSelector (T45)', () => {
  it('joins the text nodes under body, outside script, style, template and noscript', () => {
    const b = body('<h1>Q4</h1><script>var x = "live"</script><p>Sign-ups <b>grew</b> 18%.</p><template>t</template><noscript>n</noscript><style>.a{}</style>')
    expect(shownText(b).text).toBe('Q4Sign-ups grew 18%.')
  })

  it('finds a range where it was made in the same document', () => {
    const text = shownText(body('<p>The pricing page goes live at 10:00.</p><p>Risks: the rollback plan is not tested.</p>')).text
    const start = text.indexOf('rollback plan')
    expect(findSelector(text, selectorAt(text, start, start + 'rollback plan'.length))).toBe(start)
  })

  it('finds a range at the very start and end of the text', () => {
    const text = 'live at 10:00 and live at 10:00'
    expect(findSelector(text, selectorAt(text, 0, 4))).toBe(0)
    expect(findSelector(text, selectorAt(text, text.length - 5, text.length))).toBe(text.length - 5)
  })
})

describe('findSelector with repeated text (T46)', () => {
  it('picks the place whose text before and after match among three', () => {
    const text = 'goes live at 10:00. Q&A: is the page live at 10:00 JST? Yes, live at 10:00 UTC.'
    const second = text.indexOf('live at 10:00', 10)
    const sel = selectorAt(text, second, second + 'live at 10:00'.length)
    expect(findSelector(text, sel)).toBe(second)
    // the same selector after text was added in front still finds it
    expect(findSelector(`Note. ${text}`, sel)).toBe(second + 6)
  })

  it('takes the one nearest the position when two match on both sides', () => {
    const text = 'a plan b. a plan b. a plan b.'
    expect(findSelector(text, { exact: 'plan', prefix: 'a ', suffix: ' b', position: 11 })).toBe(12)
    expect(findSelector(text, { exact: 'plan', prefix: 'a ', suffix: ' b', position: 25 })).toBe(22)
  })

  it('prefers both sides matching over one side matching', () => {
    const text = 'x plan y. a plan y. a plan b.'
    expect(findSelector(text, { exact: 'plan', prefix: 'a ', suffix: ' b', position: 2 })).toBe(22)
  })
})

describe('findSelector after a rewrite (T47)', () => {
  it('finds nothing when no place matches on either side', () => {
    const before = 'The launch on Monday is set. Then the review.'
    const start = before.indexOf('launch on Monday')
    const sel = selectorAt(before, start, start + 'launch on Monday'.length)
    expect(findSelector('We moved the launch.', sel)).toBe(-1)
    expect(findSelector('Other words; launch on Monday? maybe, but elsewhere', { ...sel, prefix: 'zzz', suffix: 'yyy' })).toBe(-1)
  })

  it('still finds it by one side when the other changed', () => {
    const sel = { exact: 'launch on Monday', prefix: 'The ', suffix: ' is set.', position: 4 }
    expect(findSelector('The launch on Monday was moved.', sel)).toBe(4)
  })
})

describe('the frame script', () => {
  it('goes first in the document only where comments are shown', () => {
    expect(buildPageDoc('<p>x</p>', true, false, true).indexOf(COMMENT_SCRIPT)).toBeGreaterThan(0)
    expect(buildPageDoc('<p>x</p>', true, false, false)).toBe('<p>x</p>')
    const doc = buildSrcDoc('html', '<p>x</p>', {}, false, false, false, true)
    expect(doc.indexOf(COMMENT_SCRIPT)).toBeLessThan(doc.indexOf('<p>x</p>'))
  })

  it('accepts only well-formed selections', () => {
    const ok = { exact: 'plan', prefix: 'a ', suffix: ' b', position: 3, rect: { x: 1, y: 2, w: 3, h: 4 } }
    expect(acceptSelection(ok)).toEqual(ok)
    expect(acceptSelection({ ...ok, position: -1 })).toBeNull()
    expect(acceptSelection({ ...ok, exact: '  ' })).toBeNull()
    expect(acceptSelection({ ...ok, prefix: 'p'.repeat(33) })).toBeNull()
    expect(acceptSelection({ ...ok, exact: 'e'.repeat(1025) })).toBeNull()
    expect(acceptSelection({ ...ok, rect: undefined })).toBeNull()
  })
})
