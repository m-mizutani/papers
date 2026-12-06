import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { t } from '../i18n'
import { FULL_ACCESS } from '../utils/access'
import { AccessNote } from './AccessNote'

describe('AccessNote', () => {
  it('T20 says what the workspace lets the user do, and nothing where the body may be written', () => {
    const { rerender, container } = render(<AccessNote access={{ write: { body: false, comment: false, html: false } }} />)
    expect(screen.getByRole('note').textContent).toContain(t('readOnlyWorkspace'))
    rerender(<AccessNote access={{ write: { body: false, comment: true, html: false } }} />)
    expect(screen.getByRole('note').textContent).toContain(t('commentOnlyWorkspace'))
    rerender(<AccessNote access={FULL_ACCESS} />)
    expect(container.textContent).toBe('')
  })
})
