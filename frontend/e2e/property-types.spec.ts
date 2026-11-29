import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import type { ItemsPage, Paper, Property, User } from '../src/api/types'
import { ANONYMOUS_URL, call, createPaper, homeOf, msg, openPaper, unique, WS } from './helpers'

// The property types beyond text, select, date and person: number, checkbox,
// url, relation, dates with a time and a period, and the columns papers
// fills in (created and updated). Times are entered and shown in the user's
// time zone, which the tests set first.

interface Seeded {
  db: string
  refs: Record<string, string>
  title: string
}

async function seed(request: APIRequestContext): Promise<Seeded> {
  const title = unique('Tasks')
  const db = await call<Paper>(request, 'POST', `/workspaces/${WS}/papers`, { title, parent: await homeOf(request), kind: 'database' })
  const res = await call<{ refs: Record<string, string> }>(request, 'POST', `/workspaces/${WS}/papers/${db.id}/ops`, { ops: [
    { op: 'add_property', name: 'Estimate', property_type: 'number', ref: 'n' },
    { op: 'add_property', name: 'Blocked', property_type: 'checkbox', ref: 'c' },
    { op: 'add_property', name: 'Spec', property_type: 'url', ref: 'u' },
    { op: 'add_property', name: 'Due', property_type: 'date', ref: 'd' },
    { op: 'add_property', name: 'Depends on', property_type: 'relation', ref: 'r' },
    { op: 'insert_item', title: 'Alpha', ref: 'i1', set: { 'ref:n': 3, 'ref:u': 'https://example.com/spec', 'ref:d': '2026-12-15' } },
    { op: 'insert_item', title: 'Beta', ref: 'i2', set: { 'ref:d': '2026-12-10' } },
  ] })
  return { db: db.id, refs: res.refs, title }
}

async function setZone(request: APIRequestContext, zone: string) {
  await call<User>(request, 'PUT', '/me', { time_zone: zone })
}

async function itemsOf(request: APIRequestContext, db: string): Promise<ItemsPage> {
  return call<ItemsPage>(request, 'GET', `/workspaces/${WS}/papers/${db}/items?limit=100`)
}

async function propsOf(request: APIRequestContext, db: string): Promise<Property[]> {
  const v = await call<{ paper: { properties?: Property[] } }>(request, 'GET', `/workspaces/${WS}/papers/${db}`)
  return v.paper.properties ?? []
}

async function valueOf(request: APIRequestContext, db: string, item: string, prop: string): Promise<unknown> {
  const props = await propsOf(request, db)
  const id = props.find((p) => p.name === prop)?.id
  const row = (await itemsOf(request, db)).items.find((r) => r.item.id === item)
  return row?.values.find((v) => v.property_id === id)?.value
}

/** A cell of the table, by item title and property name. */
const cell = (page: Page, item: string, prop: string) => page.locator(`.dbt [aria-label="${item} · ${prop}"]`).first()
const header = (page: Page, name: string) => page.locator('.dbt thead th button', { hasText: name })

async function opened(page: Page, db: string) {
  await openPaper(page, db)
  await expect(page.locator('.dbt tbody tr[data-item-id]')).toHaveCount(2)
}

test('T6 T7 a number is typed in its cell, and text that is not a number stays open with the reason', async ({ page, request }) => {
  const { db, refs } = await seed(request)
  await opened(page, db)
  const sent = page.waitForRequest((r) => r.url().endsWith('/ops') && r.method() === 'POST')
  await cell(page, 'Beta', 'Estimate').click()
  await page.getByRole('textbox', { name: 'Estimate' }).fill('1,200')
  await page.keyboard.press('Enter')
  const body = (await sent).postDataJSON() as { ops: { set?: Record<string, unknown> }[] }
  expect(Object.values(body.ops[0]?.set ?? {})).toEqual([1200])
  await expect(cell(page, 'Beta', 'Estimate')).toHaveText('1,200')
  await expect.poll(() => valueOf(request, db, refs.i2 ?? '', 'Estimate')).toBe(1200)

  await cell(page, 'Alpha', 'Estimate').click()
  await page.getByRole('textbox', { name: 'Estimate' }).fill('1.2.3')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('alert')).toHaveText(msg('enterNumber'))
  await expect(page.getByRole('textbox', { name: 'Estimate' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(cell(page, 'Alpha', 'Estimate')).toHaveText('3')
  expect(await valueOf(request, db, refs.i1 ?? '', 'Estimate')).toBe(3)
})

test('T12 a checkbox cell switches on a press without opening anything', async ({ page, request }) => {
  const { db, refs } = await seed(request)
  await opened(page, db)
  const box = cell(page, 'Alpha', 'Blocked')
  await expect(box).toHaveAttribute('aria-checked', 'false')
  await box.click()
  await expect(box).toHaveAttribute('aria-checked', 'true')
  await expect(page.locator('.dbpop')).toHaveCount(0)
  await expect.poll(() => valueOf(request, db, refs.i1 ?? '', 'Blocked')).toBe(true)
  await box.click()
  await expect(box).toHaveAttribute('aria-checked', 'false')
  await expect.poll(() => valueOf(request, db, refs.i1 ?? '', 'Blocked')).toBeUndefined()
})

test('T16 a url cell links to the page in a new tab', async ({ page, request }) => {
  const { db } = await seed(request)
  await opened(page, db)
  const link = cell(page, 'Alpha', 'Spec').getByRole('link')
  await expect(link).toHaveText('example.com/spec')
  await expect(link).toHaveAttribute('href', 'https://example.com/spec')
  await expect(link).toHaveAttribute('target', '_blank')
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer')
})

test('T22 T23 the date switches change the form of the value, and an end before the start is refused', async ({ page, request }) => {
  await setZone(request, 'Asia/Tokyo')
  const { db, refs } = await seed(request)
  await opened(page, db)
  await cell(page, 'Alpha', 'Due').click()
  await page.getByRole('switch', { name: msg('includeTime') }).click()
  await expect(page.locator('.dbpop .tzn')).toHaveText(msg('timesIn', { zone: 'Asia/Tokyo' }))
  await expect.poll(() => valueOf(request, db, refs.i1 ?? '', 'Due')).toBe('2026-12-14T15:00Z')
  await page.keyboard.press('Escape')
  await expect(cell(page, 'Alpha', 'Due')).toHaveText('2026-12-15 00:00')

  await cell(page, 'Alpha', 'Due').click()
  await page.getByRole('switch', { name: msg('includeTime') }).click()
  await expect.poll(() => valueOf(request, db, refs.i1 ?? '', 'Due')).toBe('2026-12-15')
  await page.keyboard.press('Escape')
  await expect(cell(page, 'Alpha', 'Due')).toHaveText('2026-12-15')

  // a period whose end comes before its start is not saved
  await cell(page, 'Beta', 'Due').click()
  await page.getByRole('switch', { name: msg('endDate') }).click()
  await expect.poll(() => valueOf(request, db, refs.i2 ?? '', 'Due')).toBe('2026-12-10')
  await page.getByRole('textbox', { name: msg('endDate'), exact: true }).fill('2026-12-01')
  await expect(page.locator('.dbpop .err')).toHaveText(msg('endBeforeStart'))
  await page.getByRole('textbox', { name: msg('endDate'), exact: true }).fill('2026-12-12')
  await expect(page.locator('.dbpop .err')).toHaveCount(0)
  await expect.poll(() => valueOf(request, db, refs.i2 ?? '', 'Due')).toBe('2026-12-10/2026-12-12')
  await page.keyboard.press('Escape')
  await expect(cell(page, 'Beta', 'Due')).toHaveText('2026-12-10 → 2026-12-12')
})

test('T45 a relation is chosen by searching, shows as a chip, and is taken away with ✕', async ({ page, request }) => {
  const { db, refs } = await seed(request)
  const target = await createPaper(request, { title: unique('Design note') })
  await opened(page, db)
  await cell(page, 'Alpha', 'Depends on').click()
  await page.getByRole('textbox', { name: msg('searchPapers') }).fill(target.title)
  await page.getByRole('option', { name: target.title }).click()
  await expect.poll(() => valueOf(request, db, refs.i1 ?? '', 'Depends on')).toEqual([target.id])
  await page.keyboard.press('Escape')
  const chip = cell(page, 'Alpha', 'Depends on').getByRole('link', { name: target.title })
  await expect(chip).toHaveAttribute('href', `/ws/${WS}/p/${target.id}`)

  await cell(page, 'Alpha', 'Depends on').click({ position: { x: 3, y: 3 } })
  await page.locator('.dbpop .tagin').getByRole('button', { name: msg('unchoose') }).click()
  await expect.poll(() => valueOf(request, db, refs.i1 ?? '', 'Depends on')).toBeUndefined()
  await page.keyboard.press('Escape')
  await expect(chip).toHaveCount(0)
})

test('T49 T50 T27 a created and updated column is shown and hidden by its switch, keeps its values and opens nothing', async ({ page, request }) => {
  await setZone(request, 'Asia/Tokyo')
  const { db } = await seed(request)
  await opened(page, db)
  await page.getByRole('button', { name: msg('addProperty') }).click()
  await page.getByRole('tab', { name: msg('tabAutoColumns') }).click()
  await page.getByRole('switch', { name: msg('propCreatedBy') }).click()
  await page.getByRole('switch', { name: msg('propCreatedAt') }).click()
  await expect(page.getByRole('switch', { name: msg('propCreatedAt') })).toHaveAttribute('aria-checked', 'true')
  await page.keyboard.press('Escape')
  // the new columns come last
  await expect(page.locator('.dbt thead th button').nth(-2)).toHaveText(new RegExp(msg('propCreatedAt')))

  const by = cell(page, 'Alpha', msg('propCreatedBy'))
  await expect(by).toHaveText(/^@/)
  const before = await by.textContent()
  await expect(cell(page, 'Alpha', msg('propCreatedAt'))).toHaveText(/^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}$/)
  await by.click()
  await cell(page, 'Alpha', msg('propCreatedAt')).click()
  await expect(page.locator('.dbpop')).toHaveCount(0)

  // hidden from the column menu without a confirmation, then shown again
  await header(page, msg('propCreatedBy')).click()
  await page.getByRole('button', { name: msg('hideColumn') }).click()
  await expect(header(page, msg('propCreatedBy'))).toHaveCount(0)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.getByRole('button', { name: msg('addProperty') }).click()
  await page.getByRole('tab', { name: msg('tabAutoColumns') }).click()
  await expect(page.getByRole('switch', { name: msg('propCreatedBy') })).toHaveAttribute('aria-checked', 'false')
  await page.getByRole('switch', { name: msg('propCreatedBy') }).click()
  await page.keyboard.press('Escape')
  await expect(cell(page, 'Alpha', msg('propCreatedBy'))).toHaveText(before ?? '')

  // the switch turns a column off as well
  await page.getByRole('button', { name: msg('addProperty') }).click()
  await page.getByRole('tab', { name: msg('tabAutoColumns') }).click()
  await page.getByRole('switch', { name: msg('propCreatedAt') }).click()
  await page.keyboard.press('Escape')
  await expect(header(page, msg('propCreatedAt'))).toHaveCount(0)
  expect((await propsOf(request, db)).map((p) => p.type)).not.toContain('created_at')
})

test('T35 a condition on a date column carries the user\'s time zone', async ({ page, request }) => {
  await setZone(request, 'Asia/Tokyo')
  const { db } = await seed(request)
  await opened(page, db)
  await page.getByRole('button', { name: msg('filterItems') }).click()
  await page.getByRole('menuitem', { name: 'Due' }).click()
  const asked = page.waitForRequest((r) => r.url().includes('/items?') && r.url().includes('filter='))
  await page.getByRole('textbox', { name: 'Due' }).fill('2026-12-10')
  await page.keyboard.press('Enter')
  const filter = JSON.parse(new URL((await asked).url()).searchParams.get('filter') ?? '[]') as { tz?: string; date?: string }[]
  expect(filter[0]?.date).toBe('2026-12-10')
  expect(filter[0]?.tz).toBe('Asia/Tokyo')
  await expect(page.locator('.dbt tbody tr[data-item-id]')).toHaveCount(1)
})

test.describe('a user without a time zone', () => {
  test.use({ baseURL: ANONYMOUS_URL, timezoneId: 'Europe/Paris' })

  test('T53 the browser\'s time zone is saved once, and the one chosen in the settings stays', async ({ page }) => {
    const saved = page.waitForRequest((r) => r.url().endsWith('/api/v1/me') && r.method() === 'PUT')
    await page.goto(`/ws/${WS}`)
    expect((await saved).postDataJSON()).toEqual({ time_zone: 'Europe/Paris' })
    await expect.poll(async () => ((await (await page.request.get('/api/auth/me')).json()) as { user: User }).user.time_zone).toBe('Europe/Paris')

    await page.goto('/settings')
    await page.getByRole('tab', { name: msg('appearance') }).click()
    await page.getByLabel(msg('timeZone')).selectOption('Asia/Tokyo')
    await expect.poll(async () => ((await (await page.request.get('/api/auth/me')).json()) as { user: User }).user.time_zone).toBe('Asia/Tokyo')

    let puts = 0
    page.on('request', (r) => { if (r.url().endsWith('/api/v1/me') && r.method() === 'PUT') puts++ })
    await page.reload()
    await page.getByRole('tab', { name: msg('appearance') }).click()
    await expect(page.getByLabel(msg('timeZone'))).toHaveValue('Asia/Tokyo')
    expect(puts).toBe(0)
  })
})
