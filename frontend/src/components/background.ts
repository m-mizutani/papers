import type { Block, BlockProps, BlockType, Op } from '../api/types'
import { PALETTE, type PaletteColor } from '../markup/markup'

// Background colours of whole blocks and table cells (props.background,
// spec: block and cell backgrounds). The colours are the palette of D10.

/** Types that keep props.background (model.BlockType.HasBackground). */
export const BACKGROUND_TYPES = new Set<BlockType>(['paragraph', 'heading', 'quote', 'bulleted_list_item', 'numbered_list_item', 'todo', 'callout', 'table_cell'])

/** The background a block shows: a palette colour, or undefined for none or a value this UI does not know. */
export function backgroundOf(type: BlockType, props: BlockProps): PaletteColor | undefined {
  const c = props.background
  return BACKGROUND_TYPES.has(type) && c && (PALETTE as readonly string[]).includes(c) ? (c as PaletteColor) : undefined
}

/** props with the background set to colour, or without one when colour is undefined. */
export function withBackground(props: BlockProps, colour: PaletteColor | undefined): BlockProps {
  const next: BlockProps = { ...props }
  if (colour) next.background = colour
  else delete next.background
  return next
}

/**
 * The background the blocks share: the colour, undefined when none has
 * one, or null when they differ (no swatch is marked then).
 */
export function sharedBackground(blocks: Block[]): PaletteColor | undefined | null {
  const set = new Set(blocks.map((b) => backgroundOf(b.type, b.props)))
  if (set.size !== 1) return null
  return [...set][0]
}

/** One update per block whose background is not colour yet, each based on its current revision; the content is left as it is. */
export function backgroundOps(blocks: Block[], colour: PaletteColor | undefined): Op[] {
  return blocks
    .filter((b) => BACKGROUND_TYPES.has(b.type) && (b.props.background ?? undefined) !== colour)
    .map((b) => ({ op: 'update', block_id: b.id, props: withBackground(b.props, colour), base_rev: b.rev }))
}

/** Only the background of props, for a block that changes type and keeps its colour. */
export function keepBackground(props: BlockProps): BlockProps {
  return props.background ? { background: props.background } : {}
}
