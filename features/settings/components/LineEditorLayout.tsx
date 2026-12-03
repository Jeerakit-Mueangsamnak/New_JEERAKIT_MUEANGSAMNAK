'use client'

import type { ReactNode } from 'react'
import { Trash2 } from 'lucide-react'
import { TABLE_LINE_COLOUR_CLASSES } from '@/components/common/ActionButton'

/**
 * One layout for every LINE work page (owner 2026-11-17: the LINE menu fits the screen, no page scroll):
 * [list] | work area | LINE preview. Each column scrolls on its own on wide screens; narrow screens stack
 * and the whole page scrolls. min-h-0 only from lg: on a stacked (fixed-height) grid it let the rows shrink
 * below their content, so the parts drew over each other (iPad portrait, owner 2026-11-20).
 */
export function LineEditorLayout({
  list,
  listTitle,
  listAction,
  children,
  preview,
  split = false,
  halves = false,
  pair = false,
  below,
  workTitle,
  previewTitle,
  listFooter,
}: {
  /** Left column (e.g. the saved items); leave out for work area + preview only */
  list?: ReactNode
  listTitle?: string
  listAction?: ReactNode
  children: ReactNode
  preview: ReactNode
  /**
   * แก้ไขข้อความ (owner 2026-11-30): three columns list 30% | work area 40% | LINE preview 30% in portrait and landscape;
   * the page never scrolls (each column scrolls inside itself).
   */
  split?: boolean
  /**
   * Settings pages (owner 2026-12-02): the screen in two halves, the list of settings on the left and the one picked on
   * the right (its preview, if any, under it). Each half scrolls inside itself.
   */
  halves?: boolean
  /**
   * Settings pages (owner 2026-12-04): two equal halves, the settings (`children`) on the left and the LINE preview on the
   * right; `below` runs the full width under both. Each half scrolls inside itself from 768 px up.
   */
  pair?: boolean
  below?: ReactNode
  /** split only: a title bar over the work area / the preview, the same height as the list's title */
  workTitle?: ReactNode
  previewTitle?: ReactNode
  /** Under the left list (e.g. the page's save buttons, owner 2026-12-02: bottom of the left column) */
  listFooter?: ReactNode
}) {
  const listHead = (listTitle || listAction) && (
    <div className={`shrink-0 h-11 px-2 flex items-center justify-between gap-2 border-b ${TABLE_LINE_COLOUR_CLASSES}`}>
      <span className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">{listTitle}</span>
      {listAction}
    </div>
  )
  const footer = listFooter && <div className={`shrink-0 p-2 flex justify-end gap-2 border-t ${TABLE_LINE_COLOUR_CLASSES}`}>{listFooter}</div>
  if (pair) {
    return (
      <div className={`flex-1 min-h-0 overflow-y-auto md:overflow-hidden grid grid-cols-1 md:grid-cols-2 ${below ? 'md:grid-rows-[minmax(0,1fr)_auto]' : ''}`}>
        <div className={`min-w-0 md:min-h-0 flex flex-col border-b md:border-b-0 md:border-r ${TABLE_LINE_COLOUR_CLASSES}`}>
          <div className="flex-1 md:min-h-0 md:overflow-y-auto p-3 flex flex-col gap-3">{children}</div>
          {footer}
        </div>
        <aside aria-label="ตัวอย่างใน LINE" className="min-w-0 md:min-h-0 md:overflow-y-auto bg-slate-50 dark:bg-slate-900/40 p-3">
          {preview}
        </aside>
        {below && <div className={`md:col-span-2 border-t ${TABLE_LINE_COLOUR_CLASSES} p-3`}>{below}</div>}
      </div>
    )
  }
  if (halves) {
    return (
      <div className="flex-1 min-h-0 overflow-y-auto md:overflow-hidden grid grid-cols-1 md:grid-cols-2">
        <aside className={`md:min-h-0 flex flex-col border-b md:border-b-0 md:border-r ${TABLE_LINE_COLOUR_CLASSES} bg-slate-50 dark:bg-slate-900/40`}>
          {listHead}
          <ul className="flex-1 min-h-0 overflow-y-auto p-1.5 flex flex-col gap-1">{list}</ul>
          {footer}
        </aside>
        <div className="min-w-0 md:min-h-0 md:overflow-y-auto p-3 flex flex-col gap-3">
          {children}
          {preview}
        </div>
      </div>
    )
  }
  if (split && (workTitle || previewTitle)) {
    // each column under a title bar of the same height as the list's (owner 2026-12-04: รายการสินค้า)
    const bar = (title: ReactNode) => (
      <div className={`shrink-0 h-11 px-3 flex items-center justify-between gap-2 border-b ${TABLE_LINE_COLOUR_CLASSES} text-xs font-bold text-slate-900 dark:text-slate-100`}>
        {title}
      </div>
    )
    return (
      <div className="flex-1 min-h-0 overflow-hidden grid grid-cols-[minmax(0,3fr)_minmax(0,4fr)_minmax(0,3fr)]">
        <aside className={`min-h-0 flex flex-col border-r ${TABLE_LINE_COLOUR_CLASSES} bg-slate-50 dark:bg-slate-900/40`}>
          {listHead}
          <ul className="flex-1 min-h-0 overflow-y-auto p-1.5 flex flex-col gap-1.5">{list}</ul>
          {footer}
        </aside>
        <div className="min-w-0 min-h-0 flex flex-col">
          {workTitle && bar(workTitle)}
          <div className="flex-1 min-h-0 overflow-y-auto p-3 flex flex-col gap-3">{children}</div>
        </div>
        <aside aria-label="ตัวอย่างใน LINE" className={`min-h-0 flex flex-col border-l ${TABLE_LINE_COLOUR_CLASSES} bg-slate-50 dark:bg-slate-900/40`}>
          {previewTitle && bar(previewTitle)}
          <div className="flex-1 min-h-0 overflow-y-auto p-3">{preview}</div>
        </aside>
      </div>
    )
  }
  if (split) {
    return (
      <div className="flex-1 min-h-0 overflow-hidden grid grid-cols-[minmax(0,3fr)_minmax(0,4fr)_minmax(0,3fr)]">
        <aside className={`min-h-0 flex flex-col border-r ${TABLE_LINE_COLOUR_CLASSES} bg-slate-50 dark:bg-slate-900/40`}>
          {listHead}
          <ul className="flex-1 min-h-0 overflow-y-auto p-1.5 flex flex-col gap-1.5">{list}</ul>
          {footer}
        </aside>
        <div className="min-w-0 min-h-0 overflow-y-auto p-3 flex flex-col gap-3">{children}</div>
        <aside aria-label="ตัวอย่างใน LINE" className={`min-h-0 overflow-y-auto border-l ${TABLE_LINE_COLOUR_CLASSES} bg-slate-50 dark:bg-slate-900/40 p-3`}>
          {preview}
        </aside>
      </div>
    )
  }
  return (
    <div
      className={`flex-1 min-h-0 overflow-y-auto lg:overflow-hidden grid grid-cols-1 ${
        list ? 'lg:grid-cols-[220px_minmax(0,1fr)_300px]' : 'lg:grid-cols-[minmax(0,1fr)_300px]'
      }`}
    >
      {list && (
        <aside className={`lg:min-h-0 flex flex-col border-b lg:border-b-0 lg:border-r ${TABLE_LINE_COLOUR_CLASSES} bg-slate-50 dark:bg-slate-900/40`}>
          {listHead}
          <ul className="flex-1 min-h-0 overflow-y-auto p-1.5 space-y-0.5 max-h-48 lg:max-h-none">{list}</ul>
          {footer}
        </aside>
      )}
      <div className="min-w-0 lg:min-h-0 lg:overflow-y-auto p-3 flex flex-col gap-3">{children}</div>
      <aside
        aria-label="ตัวอย่างใน LINE"
        className={`lg:min-h-0 lg:overflow-y-auto border-t lg:border-t-0 lg:border-l ${TABLE_LINE_COLOUR_CLASSES} bg-slate-50 dark:bg-slate-900/40 p-3`}
      >
        {preview}
      </aside>
    </div>
  )
}

/** A row of the left list: the name only (owner 2026-11-30), optional colour dot and delete button. */
export function LineListItem({
  title,
  active,
  dot,
  onSelect,
  onDelete,
  deleteLabel,
  disabled,
}: {
  title: string
  active: boolean
  dot?: string
  onSelect: () => void
  onDelete?: () => void
  deleteLabel?: string
  disabled?: boolean
}) {
  return (
    <li
      className={`flex items-center gap-1 rounded-lg ${
        active ? 'bg-white dark:bg-slate-800 ring-1 ring-slate-200 dark:ring-slate-700' : 'hover:bg-white/60 dark:hover:bg-slate-800/60'
      }`}
    >
      <button type="button" aria-current={active} onClick={onSelect} className="flex-1 min-w-0 flex items-center gap-2 px-2.5 py-1.5 text-left cursor-pointer">
        {dot && <span className="w-3 h-3 rounded-full shrink-0" style={{ backgroundColor: dot }} />}
        <span className={`min-w-0 text-xs truncate ${active ? 'font-bold text-slate-900 dark:text-slate-100' : 'text-slate-700 dark:text-slate-300'}`}>{title}</span>
      </button>
      {onDelete && (
        <button
          type="button"
          onClick={onDelete}
          disabled={disabled}
          aria-label={deleteLabel}
          className="w-7 h-7 mr-1 shrink-0 rounded-lg flex items-center justify-center text-slate-500 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 disabled:opacity-40 cursor-pointer"
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      )}
    </li>
  )
}

/**
 * A message of the library as a card (owner 2026-11-25, line.html "คลังข้อความ"): its name only (owner 2026-11-30);
 * what is sent shows in the preview. The open one has the green edge.
 */
export function LineTemplateCard({ title, active, onSelect }: { title: string; active: boolean; onSelect: () => void }) {
  return (
    <li>
      <button
        type="button"
        aria-current={active}
        onClick={onSelect}
        className={`w-full text-left rounded-xl border-2 p-2 transition-colors cursor-pointer text-xs leading-snug ${
          active
            ? 'border-emerald-700 dark:border-emerald-400 bg-emerald-50/60 dark:bg-emerald-950/30 font-bold text-slate-900 dark:text-slate-100'
            : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:border-slate-300 dark:hover:border-slate-600 font-semibold text-slate-800 dark:text-slate-200'
        }`}
      >
        {title}
      </button>
    </li>
  )
}

/** Empty left list. */
export function LineListEmpty({ text }: { text: string }) {
  return <li className="px-2.5 py-6 text-center text-xs text-slate-500 dark:text-slate-400">{text}</li>
}

/** Title line of a block inside the work area (same look as the settings card titles). */
export function LineBlockTitle({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className={`shrink-0 pb-1.5 border-b ${TABLE_LINE_COLOUR_CLASSES} flex items-center justify-between gap-2`}>
      <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2 min-w-0">{children}</h3>
      {action}
    </div>
  )
}

/** A heading between groups of the left list (settings pages, owner 2026-12-02). */
export function LineListGroup({ title }: { title: string }) {
  return <li className="px-2.5 pt-2 pb-0.5 text-[10px] font-bold text-slate-600 dark:text-slate-400">{title}</li>
}

/**
 * A setting in the left list (owner 2026-12-02: names on the left, the one picked opens on the right), with what it is set
 * to at the end: on (green) / off (grey), or a short value.
 */
export function LineSettingListItem({
  title,
  status,
  on,
  active,
  onSelect,
}: {
  title: string
  status?: string
  on?: boolean
  active: boolean
  onSelect: () => void
}) {
  return (
    <li>
      <button
        type="button"
        aria-current={active}
        onClick={onSelect}
        className={`w-full flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-left cursor-pointer ${
          active ? 'bg-white dark:bg-slate-800 ring-1 ring-slate-200 dark:ring-slate-700' : 'hover:bg-white/60 dark:hover:bg-slate-800/60'
        }`}
      >
        <span className={`flex-1 min-w-0 text-xs truncate ${active ? 'font-bold text-slate-900 dark:text-slate-100' : 'text-slate-800 dark:text-slate-200'}`}>{title}</span>
        {status !== undefined && (
          <span
            className={`shrink-0 text-[10px] font-semibold tabular-nums ${
              on === undefined ? 'text-slate-700 dark:text-slate-300' : on ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            {status}
          </span>
        )}
      </button>
    </li>
  )
}
