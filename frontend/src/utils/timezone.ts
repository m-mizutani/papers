import type { User } from '../api/types'

// The time zone the UI enters and shows times in: the user's own setting
// (User.time_zone), or the browser's until it is saved. The setting lives on
// the server so that other browsers and AI agents use the same zone.

/** Fired with the updated user when the settings change it. */
export const USER_CHANGED = 'papers:user-changed'

let zone: string | undefined

/** The browser's IANA time zone, UTC when it has none. */
export function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

/** The time zone to enter and show times in. */
export function userTimeZone(): string {
  return zone ?? browserTimeZone()
}

export function setUserTimeZone(z: string | undefined): void {
  zone = z || undefined
}

/** Tells the app that the user changed (their time zone). */
export function announceUser(user: User): void {
  window.dispatchEvent(new CustomEvent<User>(USER_CHANGED, { detail: user }))
}

/** The IANA time zones the browser knows, with the given one first when it is missing. */
export function timeZones(current: string): string[] {
  let all: string[]
  try {
    all = Intl.supportedValuesOf('timeZone')
  } catch {
    all = []
  }
  if (!all.includes('UTC')) all = ['UTC', ...all]
  return all.includes(current) ? all : [current, ...all]
}
