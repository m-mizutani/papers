import { expect, test } from '@playwright/test'
import { agent, call, createPaper, homeOf, msg, openPaper, ops, saveVersion, titleField, unique, WS } from './helpers'
import type { Paper } from '../src/api/types'

// The browser tab's title is the open paper's title, as the page shows it,
// followed by the app's name; elsewhere it is the app's name alone.

test('T4 T7 T10 a paper titles the tab, follows typing, and gives it back on leaving', async ({ page, request }) => {
  const title = unique('Tab')
  const paper = await createPaper(request, { title, markdown: 'body' })
  await openPaper(page, paper.id)
  await expect(page).toHaveTitle(`${title} - papers`)

  // typing shows at once, before the title is sent
  await titleField(page).click()
  await page.keyboard.press('End')
  await page.keyboard.type(' v2')
  await expect(page).toHaveTitle(`${title} v2 - papers`)

  await page.locator('.sb').getByRole('link', { name: msg('papers') }).click()
  await expect(page).toHaveURL(new RegExp(`/ws/${WS}/papers$`))
  await expect(page).toHaveTitle('papers')
})

test('T8 another writer\'s title change reaches the tab', async ({ page, request, playwright, baseURL }) => {
  const paper = await createPaper(request, { title: unique('Remote'), markdown: 'body' })
  const other = await agent(playwright, request, baseURL ?? '')
  await openPaper(page, paper.id)
  // The page reads the paper again when its live connection opens; a read
  // still on its way could bring back the old title after the change.
  await page.waitForLoadState('networkidle')
  const next = unique('Renamed')
  await call(other.api, 'POST', `/workspaces/${WS}/papers/${paper.id}/ops`, { ops: [{ op: 'set_title', title: next }] })
  await expect(titleField(page)).toHaveValue(next)
  await expect(page).toHaveTitle(`${next} - papers`)
  await other.api.dispose()
})

test('T6 an untitled paper titles the tab with its untitled text', async ({ page, request }) => {
  const paper = await createPaper(request, { title: '', markdown: 'body' })
  await openPaper(page, paper.id)
  await expect(page).toHaveTitle(`${msg('untitled')} - papers`)
})

test('T5 a database titles the tab', async ({ page, request }) => {
  const title = unique('Tracker')
  const db = await call<Paper>(request, 'POST', `/workspaces/${WS}/papers`, { title, parent: await homeOf(request), kind: 'database' })
  await page.goto(`/ws/${WS}/p/${db.id}`)
  await expect(page).toHaveTitle(`${title} - papers`)
})

test('T9 a version titles the tab with its own title', async ({ page, request }) => {
  const before = unique('Old')
  const paper = await createPaper(request, { title: before, markdown: 'body' })
  await saveVersion(request, paper.id)
  await ops(request, paper.id, [{ op: 'set_title', title: unique('New') }])
  await page.goto(`/ws/${WS}/p/${paper.id}/v/1`)
  await expect(page).toHaveTitle(`${before} - papers`)
})

test('T4 an HTML paper titles the tab with its paper title', async ({ page, request }) => {
  const title = unique('Page')
  const paper = await createPaper(request, { title, kind: 'html', html: '<!doctype html><title>Inner</title><p>hi</p>' })
  await page.goto(`/ws/${WS}/p/${paper.id}`)
  await expect(page).toHaveTitle(`${title} - papers`)
})
