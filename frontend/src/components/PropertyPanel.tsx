import { useState } from 'react'
import { ApiError, api } from '../api/client'
import { asPeople, isAuto, nextColor, relationTargets, shownValue } from '../api/databaseState'
import type { BatchResult, Op, Paper, PaperRef, Property, PropertyType, PropertyValue, Value } from '../api/types'
import { useTranslation } from '../i18n'
import type { Anchor } from '../ui/Popover'
import { useToast } from '../ui/Toast'
import { isEnter } from '../utils/keyboard'
import { PersonValuePicker } from './UserMention'
import {
  AddPropertyPopover, AutoValueView, CheckMark, DateEditor, ElementPicker, RelationEditor, TYPE_ICON, ValueInput, ValueView, inputText, showsNothing, typedInPlace,
  type ElementActions,
} from './PropertyEditors'

// The property values of an item, under its title (spec 2.9 I1, I2). The
// writes go to the database's batch; the definitions come with the item's
// view and with each answer. The rows show and edit values as the table's
// cells do; the rows of the columns papers fills in are read-only.

export function PropertyPanel({ ws, item, paper, database, properties, values, papers, readOnly, onProperties, onValues }: {
  ws: string
  item: string
  /** The item's record, which the created and updated columns show. */
  paper: Paper
  database: string
  properties: Property[]
  values: Map<string, PropertyValue>
  /** The papers relation values point to that the reader may see. */
  papers?: Record<string, PaperRef>
  readOnly: boolean
  onProperties: (props: Property[]) => void
  /** Values written (put) and taken away (cleared), from an answer. */
  onValues: (put: PropertyValue[], cleared: string[]) => void
}) {
  const { t } = useTranslation()
  const toast = useToast()
  const [open, setOpen] = useState<{ prop: string; anchor: HTMLElement } | null>(null)
  const [typing, setTyping] = useState<string | null>(null)
  const [adding, setAdding] = useState<Anchor | null>(null)
  // Papers chosen in the relation editor since the view was read.
  const [chosen, setChosen] = useState<Record<string, PaperRef>>({})
  const refs = { ...(papers ?? {}), ...chosen }

  const send = async (ops: Op[], cleared: string[] = []): Promise<BatchResult | null> => {
    try {
      const res = await api.ops(ws, database, ops)
      if (res.paper?.properties) onProperties(res.paper.properties)
      onValues((res.values ?? []).filter((v) => v.paper_id === item), cleared)
      return res
    } catch (e) {
      if (e instanceof ApiError && e.status === 400) {
        // The definitions may have changed since the page was opened (only
        // the database's feed carries them): read them again.
        toast(t('dbWriteFailed', { message: e.message }))
        void api.getPaper(ws, item).then((v) => { if (v.database) onProperties(v.database.properties) }, () => undefined)
      } else {
        toast(t('sendFailed'))
      }
      return null
    }
  }

  const setValue = (prop: Property, value: Value | null) => {
    const cur = shownValue(prop, values.get(prop.id))
    if (JSON.stringify(cur ?? null) === JSON.stringify(value)) return
    void send([{ op: 'set_values', item, set: { [prop.id]: value } }], value === null ? [prop.id] : [])
  }

  const actions = (p: Property): ElementActions => ({
    create: (value) => {
      const cur = shownValue(p, values.get(p.id))
      const next = p.type === 'multi_select' ? [...((cur as string[] | undefined) ?? []), 'ref:new'] : 'ref:new'
      void send([
        { op: 'add_element', property: p.id, value, color: nextColor(p), ref: 'new' },
        { op: 'set_values', item, set: { [p.id]: next } },
      ])
    },
    update: (el, change) => void send([{ op: 'update_element', property: p.id, element: el.id, value: change.value, color: change.color }]),
    remove: (el) => void send([{ op: 'delete_element', property: p.id, element: el.id }]).then((r) => { if (r) toast(t('elementDeleted', { value: el.value })) }),
    move: (el, after) => void send([{ op: 'move_element', property: p.id, element: el.id, after: after ?? '' }]),
  })

  const press = (p: Property, target: HTMLElement) => {
    if (p.type === 'relation') {
      // A value from the feed may name papers not described yet: read the
      // item's view, which describes the ones the reader may see.
      const v = values.get(p.id)?.value
      if (Array.isArray(v) && (v as unknown[]).some((id) => typeof id === 'string' && !refs[id])) {
        void api.getPaper(ws, item).then((view) => setChosen((c) => ({ ...c, ...(view.papers ?? {}) })), () => undefined)
      }
    }
    if (typedInPlace(p.type)) setTyping(p.id)
    else if (p.type === 'checkbox') setValue(p, shownValue(p, values.get(p.id)) === true ? null : true)
    else setOpen({ prop: p.id, anchor: target })
  }

  const openProp = properties.find((p) => p.id === open?.prop)
  const openValue = openProp ? shownValue(openProp, values.get(openProp.id)) : undefined
  return (
    <div className="props" aria-label={t('properties')}>
      {properties.map((p) => {
        const v = shownValue(p, values.get(p.id))
        const nothing = showsNothing(p, v, refs)
        const shown = nothing ? (p.type === 'checkbox' ? <CheckMark on={false} /> : t('emptyValue')) : <ValueView ws={ws} prop={p} value={v} papers={refs} />
        let cell
        if (typing === p.id) {
          cell = <ValueInput prop={p} initial={inputText(p, v)} className="pv" onCommit={(nv) => { setValue(p, nv); setTyping(null) }} onCancel={() => setTyping(null)} />
        } else if (isAuto(p.type)) {
          cell = <div className="pv ro"><AutoValueView prop={p} item={paper} /></div>
        } else if (readOnly) {
          cell = <div className={`pv${nothing ? ' nil' : ''}`}>{shown}</div>
        } else if ((p.type === 'url' || p.type === 'relation') && !nothing) {
          // Links inside: a div that opens the editor, not a button.
          cell = (
            <div className="pv" role="button" tabIndex={0} aria-label={p.name}
              onClick={(e) => { if (p.type === 'relation') press(p, e.currentTarget) }}
              onKeyDown={(e) => { if (isEnter(e)) { e.preventDefault(); press(p, e.currentTarget) } }}>
              {shown}
              {p.type === 'url' && <button type="button" className="celledit" onClick={(e) => { e.stopPropagation(); press(p, e.currentTarget) }}>{t('editLink')}</button>}
            </div>
          )
        } else {
          cell = (
            <button type="button" className={`pv${nothing && p.type !== 'checkbox' ? ' nil' : ''}`} aria-label={p.name}
              role={p.type === 'checkbox' ? 'checkbox' : undefined} aria-checked={p.type === 'checkbox' ? v === true : undefined}
              onClick={(e) => press(p, e.currentTarget)}>
              {shown}
            </button>
          )
        }
        return (
          <div key={p.id} style={{ display: 'contents' }}>
            <div className="pn"><span className="ti" aria-hidden>{TYPE_ICON[p.type]}</span><span className="nm">{p.name}</span></div>
            {cell}
          </div>
        )
      })}
      {!readOnly && <button type="button" className="addp" onClick={(e) => setAdding(e.currentTarget)}>＋ {t('addProperty')}</button>}
      {open && openProp && (openProp.type === 'select' || openProp.type === 'multi_select') && (
        <ElementPicker prop={openProp} value={openValue} anchor={open.anchor}
          onChange={(v) => setValue(openProp, v)} actions={actions(openProp)} onClose={() => setOpen(null)} />
      )}
      {open && openProp?.type === 'person' && (
        <PersonValuePicker ws={ws} value={asPeople(openValue)} anchor={open.anchor} label={openProp.name}
          onChange={(v) => setValue(openProp, v)} onClose={() => setOpen(null)} />
      )}
      {open && openProp?.type === 'date' && (
        <DateEditor value={openValue as string | undefined} anchor={open.anchor}
          onChange={(v) => setValue(openProp, v)} onClose={() => setOpen(null)} />
      )}
      {open && openProp?.type === 'relation' && (
        <RelationEditor ws={ws} label={openProp.name} chosen={relationTargets(openValue, refs)} anchor={open.anchor}
          onChange={(next) => {
            setChosen((c) => ({ ...c, ...Object.fromEntries(next.map((r) => [r.id, r])) }))
            setValue(openProp, next.length ? next.map((r) => r.id) : null)
          }}
          onClose={() => setOpen(null)} />
      )}
      {adding && (
        <AddPropertyPopover anchor={adding} names={properties.map((p) => p.name)} props={properties} onClose={() => setAdding(null)}
          onAdd={(name: string, type: PropertyType) => void send([{ op: 'add_property', name, property_type: type }])}
          onShowAuto={(name, type) => void send([{ op: 'add_property', name, property_type: type }])}
          onHideAuto={(p) => void send([{ op: 'delete_property', property: p.id }])} />
      )}
    </div>
  )
}
