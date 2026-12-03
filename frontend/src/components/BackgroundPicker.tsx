import { PALETTE, type PaletteColor } from '../markup/markup'
import { useTranslation } from '../i18n'
import { Popover, type Anchor } from '../ui/Popover'

/**
 * The background colours to choose from: none and the palette, as the
 * formatting bar's background swatches. current is marked; null marks
 * nothing (the targets differ). Choosing closes it.
 */
export function BackgroundPicker({ anchor, title, current, onPick, onClose }: {
  anchor: Anchor
  title: string
  current: PaletteColor | undefined | null
  onPick: (colour: PaletteColor | undefined) => void
  onClose: () => void
}) {
  const { t } = useTranslation()
  const pick = (c: PaletteColor | undefined) => {
    onClose()
    onPick(c)
  }
  return (
    <Popover anchor={anchor} onClose={onClose} label={title}>
      <div className="mh">{title}</div>
      <div className="swatches" role="group" aria-label={title}>
        <button type="button" className={`sw${current === undefined ? ' on' : ''}`} title={t('noColor')} aria-label={`${title} ${t('noColor')}`}
          aria-pressed={current === undefined} autoFocus={current === undefined} onClick={() => pick(undefined)}>∅</button>
        {PALETTE.map((c) => (
          <button key={c} type="button" className={`sw mk-bg-${c}${current === c ? ' on' : ''}`} title={c} aria-label={`${title} ${c}`}
            aria-pressed={current === c} autoFocus={current === c} onClick={() => pick(c)}>A</button>
        ))}
      </div>
    </Popover>
  )
}
