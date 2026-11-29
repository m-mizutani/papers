import { afterEach, describe, expect, it } from 'vitest'
import { USER_CHANGED, announceUser, browserTimeZone, setUserTimeZone, timeZones, userTimeZone } from './timezone'
import type { User } from '../api/types'

describe('the user time zone', () => {
  afterEach(() => setUserTimeZone(undefined))

  it("is the browser's until the user's is set", () => {
    expect(userTimeZone()).toBe(browserTimeZone())
    setUserTimeZone('Asia/Tokyo')
    expect(userTimeZone()).toBe('Asia/Tokyo')
    setUserTimeZone('')
    expect(userTimeZone()).toBe(browserTimeZone())
  })

  it('lists the known zones with UTC, and the given one first when it is missing', () => {
    const all = timeZones('UTC')
    expect(all).toContain('UTC')
    expect(new Set(all).size).toBe(all.length)
    expect(timeZones('Mars/Base')[0]).toBe('Mars/Base')
    expect(timeZones('UTC')).not.toContain('Mars/Base')
  })

  it('announces a changed user', () => {
    const user: User = { id: 'u', email: 'u@example.com', name: 'U', time_zone: 'Europe/Paris' }
    let got: User | undefined
    const on = (e: Event) => { got = (e as CustomEvent<User>).detail }
    window.addEventListener(USER_CHANGED, on)
    announceUser(user)
    window.removeEventListener(USER_CHANGED, on)
    expect(got?.time_zone).toBe('Europe/Paris')
  })
})
