import { useTranslation } from '../i18n'

/** What the buttons of the bar do to the selected blocks. */
export interface SelectionActions {
  copy: () => void
  cut: () => void
  paste: () => void
  move: (dir: -1 | 1) => void
  remove: () => void
  clear: () => void
}

/**
 * The buttons for the selected blocks, at the bottom of the screen. They do
 * what the keyboard does to a selection (copy, cut, paste, ⌥↑/⌥↓, Delete,
 * Escape) for a touch screen that has no keyboard; global.css shows the bar
 * only on screens without hover, so it changes nothing with a mouse.
 */
export function SelectionBar({ count, actions }: { count: number; actions: SelectionActions }) {
  const { t } = useTranslation()
  const buttons: { label: string; icon: string; run: () => void; danger?: boolean }[] = [
    { label: t('copy'), icon: '⧉', run: actions.copy },
    { label: t('cut'), icon: '✂', run: actions.cut },
    { label: t('paste'), icon: '📋', run: actions.paste },
    { label: t('moveUp'), icon: '↑', run: () => actions.move(-1) },
    { label: t('moveDown'), icon: '↓', run: () => actions.move(1) },
    { label: t('deleteBlock'), icon: '🗑', run: actions.remove, danger: true },
  ]
  return (
    <div className="selbar" role="toolbar" aria-label={t('selectionActions')}>
      <div className="selbar-head">
        <span className="selbar-count" role="status">{count === 1 ? t('blockSelected') : t('blocksSelected', { n: count })}</span>
        <button type="button" className="iconbtn" aria-label={t('clearSelection')} title={t('clearSelection')} onClick={actions.clear}>✕</button>
      </div>
      <div className="selbar-btns">
        {buttons.map((b) => (
          <button key={b.label} type="button" className={`selbar-btn${b.danger ? ' danger' : ''}`} aria-label={b.label} onClick={b.run}>
            <span className="selbar-ic" aria-hidden>{b.icon}</span>
            <span className="selbar-lbl">{b.label}</span>
          </button>
        ))}
      </div>
    </div>
  )
}
