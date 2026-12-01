import { describe, expect, it } from 'vitest'
import { render } from '@testing-library/react'
import { Menu, type MenuItem } from './Menu'

function setup(items: MenuItem[]) {
  render(<Menu anchor={new DOMRect(0, 0, 10, 10)} items={items} onClose={() => undefined} />)
  const rows = [...document.querySelectorAll<HTMLButtonElement>('.mi')]
  if (rows.length !== items.length) throw new Error(`expected ${items.length} rows, got ${rows.length}`)
  return (i: number): HTMLButtonElement => {
    const row = rows[i]
    if (!row) throw new Error(`no row ${i}`)
    return row
  }
}

describe('Menu', () => {
  it('draws the check of a checked item on its own row, not as a description line', () => {
    const row = setup([
      { label: 'Product Notes', icon: '▦', checked: true, onSelect: () => undefined },
      { label: 'Security Team', icon: '▦', checked: false, onSelect: () => undefined },
    ])
    const on = row(0)
    const off = row(1)
    expect(on.querySelector('.mck')?.textContent).toBe('✓')
    expect(on.querySelector('.md')).toBeNull()
    expect(off.querySelector('.mck')).toBeNull()
  })

  it('announces checked and unchecked items as radio items', () => {
    const row = setup([
      { label: 'A', checked: true, onSelect: () => undefined },
      { label: 'B', checked: false, onSelect: () => undefined },
    ])
    const on = row(0)
    const off = row(1)
    expect(on.getAttribute('role')).toBe('menuitemradio')
    expect(on.getAttribute('aria-checked')).toBe('true')
    expect(off.getAttribute('role')).toBe('menuitemradio')
    expect(off.getAttribute('aria-checked')).toBe('false')
  })

  it('keeps items without checked as plain menu items', () => {
    const row = setup([{ label: 'All workspaces', icon: '▦', onSelect: () => undefined }])
    const plain = row(0)
    expect(plain.getAttribute('role')).toBe('menuitem')
    expect(plain.hasAttribute('aria-checked')).toBe(false)
    expect(plain.querySelector('.mck')).toBeNull()
  })
})
