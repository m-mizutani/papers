// The width at and below which the app lays itself out for a phone: the
// sidebar and the right-hand panel (history or comments) cover the paper
// instead of standing beside it (global.css uses the same width).
export const NARROW_W = 860

/** Whether a window of this width uses the phone layout. */
export function isNarrow(width: number): boolean {
  return width <= NARROW_W
}

/**
 * Whether the right-hand panel starts open: the stored choice on wider
 * screens; on a phone, where the panel covers the paper, it always starts
 * closed and the stored choice is neither read nor written.
 */
export function initialDrawer(stored: string | null, width: number): boolean {
  return !isNarrow(width) && stored === '1'
}
