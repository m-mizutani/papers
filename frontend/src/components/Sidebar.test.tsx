import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import type { Me, PaperRef, Workspace } from '../api/types'
import { t } from '../i18n'
import { FULL_ACCESS } from '../utils/access'
import { Sidebar } from './Sidebar'

const ME: Me = { user: { id: 'me1', email: 'm@example.com', name: 'Me' }, no_authn: true }
const WS: Workspace = { id: 'w', name: 'Handbook', home_paper_id: 'h', access: FULL_ACCESS }
const HOME = { id: 'h', title: 'Handbook', kind: 'blocks', visibility: 'public' } as PaperRef

function show(canCreate: boolean) {
  const noop = () => {}
  render(
    <MemoryRouter>
      <Sidebar me={ME} workspaces={[WS]} ws="w" data={{ home: HOME, favorites: [], recent: [], unfiled_count: 0 }} expand={new Set()} version={0}
        onSearch={noop} onNew={canCreate ? noop : undefined} onNewInside={canCreate ? noop : undefined} onSignOut={noop} onChanged={noop} />
    </MemoryRouter>,
  )
}

describe('Sidebar', () => {
  it('T20 offers to create papers only where the body may be written', () => {
    show(true)
    expect(screen.queryByRole('button', { name: t('newPaper') })).toBeTruthy()
    expect(screen.queryByRole('button', { name: t('newInside', { title: t('home') }) })).toBeTruthy()
  })

  it('T20 has no New and no ＋ where the body may not be written', () => {
    show(false)
    expect(screen.queryByRole('button', { name: t('newPaper') })).toBeNull()
    expect(screen.queryByRole('button', { name: t('newInside', { title: t('home') }) })).toBeNull()
  })
})
