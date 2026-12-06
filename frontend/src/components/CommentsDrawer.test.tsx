import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import type { Block, Comment, Me } from '../api/types'
import { t } from '../i18n'
import { CommentsDrawer } from './CommentsDrawer'

const ME: Me = { user: { id: 'me1', email: 'm@example.com', name: 'Me' }, no_authn: true }
const first: Comment = {
  id: 'c1', workspace_id: 'w', paper_id: 'p', block_id: 'b1', body: 'Add the date of the change', place: 'block',
  created_by: { kind: 'human', user_id: 'u2', name: 'Alice' }, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
}
const block = { id: 'b1', type: 'paragraph', content: 'Rules', props: {}, rev: 1 } as unknown as Block

function show(canWrite: boolean) {
  const noop = () => {}
  render(
    <MemoryRouter>
      <CommentsDrawer threads={[{ first, replies: [], place: 'block' }]} failed={false} onRetry={noop} blocks={new Map([['b1', block]])} base="/ws/w/p/p"
        tab="open" onTab={noop} active={null} onSelect={noop} target={null} onPost={async () => true} onCancel={noop} me={ME} canWrite={canWrite}
        run={async () => true} htmlFound={new Map()} onClose={noop} />
    </MemoryRouter>,
  )
}

describe('CommentsDrawer', () => {
  it('T21 offers reply and resolve where comments may be written', () => {
    show(true)
    expect(screen.queryByRole('button', { name: t('replyPlaceholder') })).toBeTruthy()
    expect(screen.queryByRole('button', { name: t('resolve') })).toBeTruthy()
  })

  it('T21 shows the comments without reply and resolve where they may not be written', () => {
    show(false)
    expect(screen.getByText('Add the date of the change')).toBeTruthy()
    expect(screen.queryByRole('button', { name: t('replyPlaceholder') })).toBeNull()
    expect(screen.queryByRole('button', { name: t('resolve') })).toBeNull()
  })
})
