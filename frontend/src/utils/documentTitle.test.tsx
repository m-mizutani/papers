import { afterEach, describe, expect, it } from 'vitest'
import { render } from '@testing-library/react'
import { APP_TITLE, useDocumentTitle } from './documentTitle'

function Page({ name }: { name?: string }) {
  useDocumentTitle(name)
  return null
}

describe('useDocumentTitle', () => {
  afterEach(() => { document.title = APP_TITLE })

  it('shows the name before the app name (T1)', () => {
    render(<Page name="Release notes" />)
    expect(document.title).toBe('Release notes - papers')
  })

  it('follows a changed name (T2)', () => {
    const r = render(<Page name="A" />)
    r.rerender(<Page name="B" />)
    expect(document.title).toBe('B - papers')
  })

  it('shows the app name without a name and after the page goes (T3)', () => {
    const r = render(<Page />)
    expect(document.title).toBe('papers')
    r.rerender(<Page name="A" />)
    expect(document.title).toBe('A - papers')
    r.unmount()
    expect(document.title).toBe('papers')
  })
})
