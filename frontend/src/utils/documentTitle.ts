import { useEffect } from 'react'

/** The browser tab's title when no paper is open (as in index.html). */
export const APP_TITLE = 'papers'

/** The tab title for a paper's shown name, or the app's own without one. */
export function documentTitle(name?: string): string {
  return name ? `${name} - ${APP_TITLE}` : APP_TITLE
}

/**
 * Keeps the browser tab's title on the name a page shows (the paper's title,
 * or its untitled text), and puts the app's own back when the page goes.
 */
export function useDocumentTitle(name?: string): void {
  useEffect(() => {
    document.title = documentTitle(name)
  }, [name])
  useEffect(() => () => { document.title = APP_TITLE }, [])
}
