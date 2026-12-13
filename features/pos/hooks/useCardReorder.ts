'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type React from 'react'

/** Hold a product card this long (owner 2026-12-12: 3 วินาที) before it can be moved. */
export const REORDER_HOLD_MS = 3000
/** A finger or mouse that drifts further than this while holding is scrolling, not holding. */
const HOLD_TOLERANCE_PX = 10
/** Near the top / bottom edge of the grid while moving, the grid scrolls by itself. */
const EDGE_PX = 48
const EDGE_STEP_PX = 14

export interface CardReorderDrag {
  /** หมวด the card belongs to; it moves only among the cards of this หมวด. */
  category: string
  id: string
  /** Card ids of this หมวด on screen, in their current (moving) order. */
  ids: string[]
  startIds: string[]
}

interface Options {
  /** Card list of the หมวด, as on screen, at the moment the hold finishes. */
  idsOf: (category: string) => string[]
  onDrop: (drag: CardReorderDrag) => void
  scrollRef: React.RefObject<HTMLElement | null>
}

/**
 * Hold a card 3 s, then drag it among the cards of its own group (หมวด, or the cart lines) — mouse, pen or finger.
 * Cards carry data-reorder-id / data-reorder-category; the card under the pointer decides the new place.
 */
export function useCardReorder({ idsOf, onDrop, scrollRef }: Options) {
  const [drag, setDrag] = useState<CardReorderDrag | null>(null)
  const dragRef = useRef<CardReorderDrag | null>(null)
  const cleanupRef = useRef<(() => void) | null>(null)
  const suppressClickRef = useRef(false)
  const latest = useRef({ idsOf, onDrop })
  latest.current = { idsOf, onDrop }

  const update = (next: CardReorderDrag | null) => {
    dragRef.current = next
    setDrag(next)
  }

  useEffect(() => () => cleanupRef.current?.(), [])

  const startPress = useCallback(
    (e: React.PointerEvent<HTMLElement>, id: string, category: string) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return
      cleanupRef.current?.()
      const startX = e.clientX
      const startY = e.clientY

      const timer = window.setTimeout(() => {
        const ids = latest.current.idsOf(category)
        if (!ids.includes(id)) return
        suppressClickRef.current = true
        update({ category, id, ids, startIds: ids })
        if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') navigator.vibrate(40)
      }, REORDER_HOLD_MS)

      const finish = () => {
        cleanup()
        const current = dragRef.current
        if (!current) return
        update(null)
        // The tap that ends the move must not also put the product in the cart.
        window.setTimeout(() => {
          suppressClickRef.current = false
        }, 400)
        latest.current.onDrop(current)
      }

      const onMove = (ev: PointerEvent) => {
        const current = dragRef.current
        if (!current) {
          if (Math.hypot(ev.clientX - startX, ev.clientY - startY) > HOLD_TOLERANCE_PX) cleanup()
          return
        }
        ev.preventDefault()
        const scroller = scrollRef.current
        if (scroller) {
          const rect = scroller.getBoundingClientRect()
          if (ev.clientY < rect.top + EDGE_PX) scroller.scrollTop -= EDGE_STEP_PX
          else if (ev.clientY > rect.bottom - EDGE_PX) scroller.scrollTop += EDGE_STEP_PX
        }
        const target = document
          .elementFromPoint(ev.clientX, ev.clientY)
          ?.closest<HTMLElement>('[data-reorder-id]')
        const targetId = target?.dataset.reorderId
        if (!target || !targetId || targetId === current.id) return
        if (target.dataset.reorderCategory !== current.category) return
        const from = current.ids.indexOf(current.id)
        const to = current.ids.indexOf(targetId)
        if (from === -1 || to === -1) return
        const ids = [...current.ids]
        ids.splice(from, 1)
        ids.splice(to, 0, current.id)
        update({ ...current, ids })
      }

      // A finger that moves a picked-up card must not scroll the page.
      const onTouchMove = (ev: TouchEvent) => {
        if (dragRef.current && ev.cancelable) ev.preventDefault()
      }

      // iPad Safari (owner 2026-12-13): a long press selects the text and shows the copy bar. While the
      // finger is down, nothing on the page can be selected and the press menu does not open.
      const root = document.documentElement.style
      const before = { webkit: root.getPropertyValue('-webkit-user-select'), plain: root.getPropertyValue('user-select') }
      root.setProperty('-webkit-user-select', 'none')
      root.setProperty('user-select', 'none')
      window.getSelection()?.removeAllRanges()
      const block = (ev: Event) => ev.preventDefault()

      const cleanup = () => {
        window.clearTimeout(timer)
        document.removeEventListener('pointermove', onMove)
        document.removeEventListener('pointerup', finish)
        document.removeEventListener('pointercancel', finish)
        document.removeEventListener('touchmove', onTouchMove)
        document.removeEventListener('selectstart', block)
        document.removeEventListener('contextmenu', block)
        root.setProperty('-webkit-user-select', before.webkit)
        root.setProperty('user-select', before.plain)
        if (cleanupRef.current === cleanup) cleanupRef.current = null
      }

      document.addEventListener('selectstart', block)
      document.addEventListener('contextmenu', block)
      document.addEventListener('pointermove', onMove, { passive: false })
      document.addEventListener('pointerup', finish)
      document.addEventListener('pointercancel', finish)
      document.addEventListener('touchmove', onTouchMove, { passive: false })
      cleanupRef.current = cleanup
    },
    [scrollRef]
  )

  /** True right after a hold / move: the click that follows is not a pick. */
  const consumeClick = useCallback(() => suppressClickRef.current, [])

  return { drag, startPress, consumeClick }
}
