'use client'

/**
 * แก้ไขข้อความ dropdown of the LINE menu (owner 2026-11-30, like a Windows right-click menu): ลูกค้า ▸ / พนักงาน ▸ /
 * เจ้าของ ▸ open their sections at the side, แม่แบบของร้าน and การ์ดบิล are picked straight away. The side list opens on
 * hover (mouse) or on tap (iPad); it opens to the left when there is no room on the right.
 */
import { useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { ModalPortal } from '@/components/common/ModalPortal'
import { TAB_BUTTON_BASE_CLASSES } from '@/components/common/ActionButton'
import { useClickOutside } from '@/lib/hooks/useClickOutside'
import { LINE_TEMPLATE_CATEGORIES, LINE_TEMPLATE_SECTIONS, type LineTemplateCategory, type LineTemplateSection } from '@/lib/line/config'

export type LineMessagePick = LineTemplateCategory | 'OWN' | 'CARD'
const OTHER_PICKS: ReadonlyArray<{ id: Exclude<LineMessagePick, LineTemplateCategory>; label: string }> = [
  { id: 'OWN', label: 'แม่แบบของร้าน' },
  { id: 'CARD', label: 'การ์ดบิล' },
]
export const isTemplateCategory = (p: LineMessagePick | null): p is LineTemplateCategory => p === 'CUSTOMER' || p === 'STAFF' || p === 'OWNER'
/** The section on screen: the one kept if the group has it, else the group's first. */
export const sectionIn = (category: LineTemplateCategory, section: LineTemplateSection): LineTemplateSection =>
  LINE_TEMPLATE_SECTIONS[category].some((s) => s.id === section) ? section : LINE_TEMPLATE_SECTIONS[category][0].id

const MENU_WIDTH = 176
const SIDE_WIDTH = 200
const ITEM = 'w-full text-left px-3 py-2 rounded-lg font-bold flex items-center justify-between gap-2 cursor-pointer transition-colors'
const ITEM_IDLE = 'text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700/80'
const ITEM_OPEN = 'bg-slate-100 dark:bg-slate-700 text-slate-900 dark:text-slate-100'
const PANEL = 'bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl shadow-2xl p-1 space-y-0.5 text-xs'

export function LineMessageMenu({
  pick,
  section,
  onPick,
}: {
  pick: LineMessagePick
  section: LineTemplateSection
  onPick: (pick: LineMessagePick, section?: LineTemplateSection) => void
}) {
  const [open, setOpen] = useState(false)
  const [side, setSide] = useState<LineTemplateCategory | null>(null)
  const [place, setPlace] = useState({ top: 0, left: 0, sideLeft: false })
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  useClickOutside([triggerRef, menuRef], () => setOpen(false), open)

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      setOpen(false)
    }
    const close = () => setOpen(false)
    document.addEventListener('keydown', onKey, true)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('keydown', onKey, true)
      window.removeEventListener('resize', close)
    }
  }, [open])

  const toggle = () => {
    if (!open && triggerRef.current) {
      const r = triggerRef.current.getBoundingClientRect()
      const left = Math.max(8, Math.min(r.left, window.innerWidth - MENU_WIDTH - 8))
      setPlace({ top: r.bottom + 4, left, sideLeft: left + MENU_WIDTH + SIDE_WIDTH > window.innerWidth - 8 })
      setSide(isTemplateCategory(pick) ? pick : null)
    }
    setOpen((o) => !o)
  }
  const choose = (p: LineMessagePick, s?: LineTemplateSection) => {
    onPick(p, s)
    setOpen(false)
  }

  const label = isTemplateCategory(pick)
    ? `${LINE_TEMPLATE_CATEGORIES.find((c) => c.id === pick)?.label} › ${LINE_TEMPLATE_SECTIONS[pick].find((s) => s.id === sectionIn(pick, section))?.label}`
    : OTHER_PICKS.find((o) => o.id === pick)?.label

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label="แก้ไขข้อความ"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={toggle}
        className={`${TAB_BUTTON_BASE_CLASSES} max-w-[22rem] justify-between border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs`}
      >
        <span className="truncate">แก้ไขข้อความ · {label}</span>
        <ChevronDown className={`w-3.5 h-3.5 shrink-0 text-slate-600 dark:text-slate-400 transition-transform ${open ? 'rotate-180 text-emerald-700 dark:text-emerald-400' : ''}`} />
      </button>
      {open && (
        <ModalPortal>
          <div ref={menuRef} role="menu" aria-label="แก้ไขข้อความ" style={{ position: 'fixed', top: place.top, left: place.left, width: MENU_WIDTH, zIndex: 9999 }} className={PANEL}>
            {LINE_TEMPLATE_CATEGORIES.map((c) => (
              <div key={c.id} className="relative" onMouseEnter={() => setSide(c.id)}>
                <button
                  type="button"
                  role="menuitem"
                  aria-haspopup="menu"
                  aria-expanded={side === c.id}
                  onClick={() => setSide(c.id)}
                  className={`${ITEM} ${side === c.id ? ITEM_OPEN : ITEM_IDLE} ${pick === c.id ? 'text-emerald-700 dark:text-emerald-300' : ''}`}
                >
                  <span className="truncate">{c.label}</span>
                  <ChevronRight className="w-3.5 h-3.5 shrink-0" />
                </button>
                {side === c.id && (
                  <div
                    role="menu"
                    aria-label={c.label}
                    style={{ width: SIDE_WIDTH }}
                    className={`absolute top-0 ${place.sideLeft ? 'right-full mr-1.5' : 'left-full ml-1.5'} ${PANEL}`}
                  >
                    {LINE_TEMPLATE_SECTIONS[c.id].map((s) => {
                      const on = pick === c.id && sectionIn(c.id, section) === s.id
                      return (
                        <button key={s.id} type="button" role="menuitemradio" aria-checked={on} onClick={() => choose(c.id, s.id)} className={`${ITEM} ${ITEM_IDLE} justify-start`}>
                          <span aria-hidden className={`w-1.5 h-1.5 rounded-full shrink-0 ${on ? 'bg-emerald-700 dark:bg-emerald-400' : 'bg-transparent'}`} />
                          <span className={`truncate ${on ? 'text-emerald-700 dark:text-emerald-300' : ''}`}>{s.label}</span>
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
            ))}
            <div aria-hidden className="my-1 h-px bg-slate-200 dark:bg-slate-700" />
            {OTHER_PICKS.map((o) => (
              <button
                key={o.id}
                type="button"
                role="menuitemradio"
                aria-checked={pick === o.id}
                onMouseEnter={() => setSide(null)}
                onClick={() => choose(o.id)}
                className={`${ITEM} ${ITEM_IDLE} ${pick === o.id ? 'text-emerald-700 dark:text-emerald-300' : ''}`}
              >
                <span className="truncate">{o.label}</span>
              </button>
            ))}
          </div>
        </ModalPortal>
      )}
    </>
  )
}
