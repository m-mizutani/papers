import cases from '../../../testdata/markup/cases.json'
import { normalize, plainText, standardMarkdown, withoutComments } from './markup'

interface Case { in: string; normalized?: string; plain?: string; error?: boolean }

describe('markup shared cases', () => {
  for (const c of cases as Case[]) {
    it(JSON.stringify(c.in), () => {
      if (c.error) {
        expect(() => normalize(c.in)).toThrow()
        return
      }
      const got = normalize(c.in)
      expect(got).toBe(c.normalized)
      expect(normalize(got)).toBe(got)
      expect(plainText(c.in)).toBe(c.plain)
    })
  }
})

describe('withoutComments and standardMarkdown', () => {
  const ID = '1aCommentAAAAAAAAAAAAA'
  const B = '1bCommentBBBBBBBBBBBBB'

  it('drops comment ranges, nested or inside formats, and keeps their text and formats', () => {
    expect(withoutComments(`a [b]{comment=${ID}} c`)).toBe('a b c')
    expect(withoutComments(`[x [y]{comment=${B}}]{comment=${ID}}`)).toBe('x y')
    expect(withoutComments(`**[bold]{comment=${ID}}** [red]{.red}`)).toBe('**bold** [red]{.red}')
    expect(withoutComments('no comments [x]{.blue}')).toBe('no comments [x]{.blue}')
  })

  it('returns markup that does not parse as it is', () => {
    const bad = `[x]{.purplish} [y]{comment=${ID}}`
    expect(withoutComments(bad)).toBe(bad)
    expect(standardMarkdown(bad)).toBe(bad)
  })

  it('keeps standard Markdown and drops colours, comment ranges and mentions to their text', () => {
    expect(standardMarkdown(`[**red**]{.red .bg-yellow} [@Ann Lee]{user=${ID}} [c]{comment=${ID}}`)).toBe('**red** @Ann Lee c')
    expect(standardMarkdown('*i* ~~s~~ `code` [link](https://example.com)')).toBe('*i* ~~s~~ `code` [link](https://example.com)')
  })
})
