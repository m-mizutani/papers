import { describe, expect, it } from 'vitest'
import { ApiError } from '../api/client'
import type { WorkspaceAccess } from '../api/types'
import { FULL_ACCESS, accessOf, paperAbilities, refusedHTML } from './access'

const access = (body: boolean, comment: boolean, html: boolean): WorkspaceAccess => ({ write: { body, comment, html } })

describe('access', () => {
  it('T20 the body is edited only where the workspace lets it be written', () => {
    expect(paperAbilities(FULL_ACCESS, true).canEdit).toBe(true)
    expect(paperAbilities(access(false, true, false), true).canEdit).toBe(false)
    expect(paperAbilities(access(false, false, false), true).canEdit).toBe(false)
    // a paper in the trash or moving is not edited whatever the access
    expect(paperAbilities(FULL_ACCESS, false).canEdit).toBe(false)
    expect(accessOf(undefined)).toEqual(FULL_ACCESS)
  })

  it('T21 comments are written where comments are allowed, apart from the body', () => {
    expect(paperAbilities(access(false, true, false), true).canComment).toBe(true)
    expect(paperAbilities(access(true, false, true), true)).toEqual({ canEdit: true, canComment: false })
    expect(paperAbilities(FULL_ACCESS, true, true).canComment).toBe(false) // the in-browser demo
  })

  it('T22 a 403 is an HTML refusal only where the body may be written and HTML may not', () => {
    const denied = new ApiError(403, 'permission_denied', 'no')
    expect(refusedHTML(denied, access(true, true, false))).toBe(true)
    expect(refusedHTML(denied, FULL_ACCESS)).toBe(false)
    expect(refusedHTML(denied, access(false, true, false))).toBe(false)
    expect(refusedHTML(new ApiError(400, 'invalid_argument', 'no'), access(true, true, false))).toBe(false)
  })
})
