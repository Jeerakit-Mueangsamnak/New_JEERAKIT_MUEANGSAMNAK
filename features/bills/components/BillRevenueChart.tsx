'use client'

import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ACTION_BUTTON_BASE_CLASSES,
  BUTTON_FUNCTION_COLOURS,
  TAB_BUTTON_ACTIVE_CLASSES,
  TAB_BUTTON_BASE_CLASSES,
  TAB_BUTTON_INACTIVE_CLASSES,
  TAB_CONTAINER_CLASSES,
} from '@/components/common/ActionButton'
import { formatBaht } from '@/features/bills/utils/bill-workspace'
import {
  REVENUE_UNITS,
  countOf,
  revenueChartData,
  revenueSpan,
  type RevenueRow,
  type RevenueSeries,
  type RevenueSource,
  type RevenueUnit,
} from '@/features/bills/utils/revenue-chart'
import { cachedRevenueRows, fetchRevenueRows } from '@/features/bills/services/revenue-chart-service'
import { dbErrorMessage } from '@/lib/db/rpc'

/**
 * กราฟรายได้ หน้าจัดการบิล (owner 2026-12-08, in place of the four count cards; owner only): a line per product
 * (the top 5 of what is on screen, the rest as "อื่น ๆ"), by วัน (7 days across) / สัปดาห์ / เดือน / ปี.
 * The chart is one long strip: drag it (finger, mouse, trackpad) and it follows the hand like a rope one period (day) at
 * a time, a flick keeps it stepping and slowing down (no jump of a whole window, no ‹ › buttons). Older periods load before they come into view.
 * Pointing at or tapping a point shows that period's amount. It fills the box it is put in (the page gives it 40%).
 * Tab ยอดเงิน / กราฟเส้น (owner 2026-12-15): ยอดเงิน shows each period as a box with its whole amount, on the same
 * draggable strip. ยอดเงิน is the money actually taken in each period (owner 2026-12-26: bills_payment_chart, deposits
 * in, money given back out on its day), one amount per period, header รับชำระ and no product list; กราฟเส้น stays revenue.
 */

const MIN_PLOT_HEIGHT = 80
const PAD = { left: 44, right: 10, top: 8, bottom: 20 }
/** A tap moves less than this; more is a drag. */
const TAP_PX = 8
/** Periods read in one go from the server, per window width (years: 2 windows = 10 years, the server takes at most
 *  4000 days in one read). */
const chunkWindows = (unit: RevenueUnit) => (unit === 'year' ? 2 : 4)
/** After a flick: speed kept per 16 ms frame, and the speed (px/ms) under which it stops. */
const FRICTION = 0.95
const STOP_SPEED = 0.02

const axisMoney = (v: number) => {
  const a = Math.abs(v)
  const s = a >= 1_000_000 ? `${+(a / 1_000_000).toFixed(1)}M` : a >= 1000 ? `${+(a / 1000).toFixed(1)}k` : String(Math.round(a))
  return v < 0 ? `-${s}` : s
}

/** Whole baht, no ".00" (owner 2026-12-15: "ยอดเงินจำนวนเต็ม"). */
const wholeBaht = (v: number) => Math.round(v).toLocaleString('th-TH')

/** ยอดเงิน = one box per period with its whole amount; กราฟเส้น = the lines (owner 2026-12-15). */
type RevenueView = 'amount' | 'line'
const REVENUE_VIEWS: ReadonlyArray<{ id: RevenueView; label: string }> = [
  { id: 'amount', label: 'ยอดเงิน' },
  { id: 'line', label: 'กราฟเส้น' },
]

export function BillRevenueChart() {
  // React's id has colons (":r0:"), which iPad Safari cannot follow in url(#…): the lines were not drawn there
  const clipId = `revenue-clip-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  const [view, setView] = useState<RevenueView>('line')
  /** The line view keeps room on the left for the money axis; the amount view has no axis. */
  const padL = view === 'line' ? PAD.left : 0
  const source: RevenueSource = view === 'amount' ? 'paid' : 'revenue'
  const [unit, setUnit] = useState<RevenueUnit>('day')
  const count = countOf(unit)
  /** How far back the right edge is, in whole periods (0 = the current period at the right edge). The hand moves a finer
   *  position (posRef); the chart steps one period at a time (owner 2026-12-08: "ขยับทีละ 1 วัน"). */
  const [pos, setPos] = useState(0)
  /** Where the chart came to rest: the lines (top 5) are chosen there, so they do not swap while dragging. */
  const [rest, setRest] = useState(0)

  // ── the plot is drawn at the real size of its box (text never stretches)
  const boxRef = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(600)
  const [height, setHeight] = useState(160)
  useLayoutEffect(() => {
    const el = boxRef.current
    if (!el) return
    const measure = () => {
      const r = el.getBoundingClientRect()
      setWidth(Math.max(240, Math.round(r.width)))
      setHeight(Math.max(MIN_PLOT_HEIGHT, Math.round(r.height)))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const innerW = width - padL - PAD.right
  const innerH = height - PAD.top - PAD.bottom
  /** Width of one period on screen. */
  const step = innerW / count
  /** Centre of period k on screen. */
  const xOf = (k: number) => padL + innerW - step / 2 - (k - pos) * step

  // ── data, read in chunks of periods (chunk j = periods j*C .. j*C+C-1), kept per unit
  const chunk = count * chunkWindows(unit)
  const [chunks, setChunks] = useState<Record<string, RevenueRow[]>>({})
  const [failed, setFailed] = useState<string | null>(null)
  const asked = useRef(new Set<string>())
  const chunkKey = useCallback((j: number) => `${source}|${unit}|${j}`, [source, unit])
  const drawnNewest = Math.max(0, Math.floor(pos) - 1)
  const drawnOldest = Math.ceil(pos) + count
  useEffect(() => {
    if (failed) return
    // what is drawn, plus one more window further back, so it is there before it is reached
    const first = Math.floor(drawnNewest / chunk)
    const last = Math.floor((drawnOldest + count) / chunk)
    for (let j = first; j <= last; j++) {
      const key = chunkKey(j)
      if (asked.current.has(key)) continue
      asked.current.add(key)
      const span = revenueSpan(unit, j * chunk, chunk)
      // read within the last minute: shown at once (and read again only when older)
      const hit = cachedRevenueRows(source, unit, span.from, span.to)
      if (hit) setChunks((c) => ({ ...c, [key]: hit.rows }))
      if (hit?.fresh) continue
      fetchRevenueRows(source, unit, span.from, span.to)
        .then((rows) => setChunks((c) => ({ ...c, [key]: rows })))
        .catch((e: unknown) => {
          asked.current.delete(key)
          setFailed(dbErrorMessage(e instanceof Error ? e.message : String(e)))
        })
    }
  }, [source, unit, chunk, count, drawnNewest, drawnOldest, chunkKey, failed])
  const rows = useMemo(
    () => Object.entries(chunks).filter(([k]) => k.startsWith(`${source}|${unit}|`)).flatMap(([, r]) => r),
    [chunks, source, unit]
  )
  let loading = false
  for (let j = Math.floor(drawnNewest / chunk); j <= Math.floor(drawnOldest / chunk); j++) if (!chunks[chunkKey(j)]) loading = true

  // ── lines: chosen where the chart rests; drawn for every period on screen (plus one each side)
  const restSpan = useMemo(() => revenueSpan(unit, Math.max(0, Math.round(rest)), count), [unit, rest, count])
  const fixed: RevenueSeries[] = useMemo(() => revenueChartData(rows, restSpan).series, [rows, restSpan])
  const drawnSpan = useMemo(() => revenueSpan(unit, drawnNewest, drawnOldest - drawnNewest + 1), [unit, drawnNewest, drawnOldest])
  const drawn = useMemo(() => revenueChartData(rows, drawnSpan, fixed), [rows, drawnSpan, fixed])
  /** k of drawn point i (the span is oldest first). */
  const kOf = (i: number) => drawnOldest - i
  // the header: the whole periods mostly on screen
  const shownSpan = useMemo(() => revenueSpan(unit, Math.max(0, Math.round(pos)), count), [unit, pos, count])
  const shown = useMemo(() => revenueChartData(rows, shownSpan, fixed), [rows, shownSpan, fixed])

  // ── y scale from what is on screen
  let max = 0
  let min = 0
  drawn.points.forEach((p, i) => {
    const k = kOf(i)
    if (k < pos - 1 || k > pos + count) return
    for (const s of drawn.series) {
      const v = Number(p[s.key]) || 0
      if (v > max) max = v
      if (v < min) min = v
    }
  })
  if (max === min) max = min + 100
  const yAt = (v: number) => PAD.top + ((max - v) / (max - min)) * innerH
  const ticks = [0, 1, 2, 3].map((i) => max - ((max - min) * i) / 3)
  const labelEvery = Math.max(1, Math.ceil(46 / step))
  const hasRevenue = drawn.series.length > 0

  // ── dragging, flick and wheel
  const posRef = useRef(0)
  const drag = useRef<{ x: number; lastX: number; lastT: number; v: number; moved: boolean } | null>(null)
  const anim = useRef<number | null>(null)
  const wheelRest = useRef<ReturnType<typeof setTimeout> | null>(null)
  const stopSlide = () => {
    if (anim.current !== null) cancelAnimationFrame(anim.current)
    anim.current = null
  }
  const moveTo = (p: number) => {
    const next = Math.max(0, p)
    posRef.current = next
    setPos(Math.round(next))
    return next
  }
  /** At rest the hand's position becomes the whole period shown. */
  const settle = () => {
    posRef.current = Math.round(posRef.current)
    setRest(posRef.current)
  }
  useEffect(
    () => () => {
      if (anim.current !== null) cancelAnimationFrame(anim.current)
      if (wheelRest.current) clearTimeout(wheelRest.current)
    },
    []
  )

  /** The point nearest to where the pointer is: the closest period, then the closest line there. */
  const [tip, setTip] = useState<{ k: number; key: string } | null>(null)
  const pointAt = (clientX: number, clientY: number): { k: number; key: string } | null => {
    const el = boxRef.current
    if (!el || !hasRevenue || view !== 'line') return null
    const r = el.getBoundingClientRect()
    const k = Math.max(0, Math.round(pos + (padL + innerW - step / 2 - (clientX - r.left)) / step))
    const p = drawn.points[drawnOldest - k]
    if (!p) return null
    let best = drawn.series[0].key
    let gap = Infinity
    for (const s of drawn.series) {
      const d = Math.abs(yAt(Number(p[s.key]) || 0) - (clientY - r.top))
      if (d < gap) {
        gap = d
        best = s.key
      }
    }
    return { k, key: best }
  }
  const tipSeries = tip ? drawn.series.find((s) => s.key === tip.key) : undefined
  const tipPoint = tip && tipSeries ? drawn.points[drawnOldest - tip.k] : undefined
  const tipTotal = tipPoint ? drawn.series.reduce((sum, s) => sum + (Number(tipPoint[s.key]) || 0), 0) : 0

  /** Each drawn period's amount (all lines added), for the amount view. */
  const periodTotals = drawn.points.map((p) => drawn.series.reduce((sum, s) => sum + (Number(p[s.key]) || 0), 0))
  /** Text of the amount boxes shrinks when a box is narrow (12 months across an iPad). */
  const amountText = step >= 90 ? 'text-base' : step >= 64 ? 'text-sm' : 'text-[11px]'

  const pickView = (v: RevenueView) => {
    setView(v)
    setTip(null)
  }

  const pickUnit = (u: RevenueUnit) => {
    stopSlide()
    setUnit(u)
    moveTo(0)
    setRest(0)
    setTip(null)
  }

  return (
    <section aria-label="กราฟรายได้" className="h-full min-h-0 p-2 flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex items-baseline gap-2 mr-auto">
          <h2 className="text-xs font-bold text-slate-800 dark:text-slate-200">{view === 'amount' ? 'รับชำระ' : 'รายได้'}</h2>
          <span className="text-sm font-black text-emerald-700 dark:text-emerald-400 tabular-nums">฿{formatBaht(shown.total)}</span>
          <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 truncate">{shownSpan.rangeLabel}</span>
        </div>
        <div role="tablist" aria-label="แสดงเป็น" className={TAB_CONTAINER_CLASSES}>
          {REVENUE_VIEWS.map((v) => (
            <button
              key={v.id}
              type="button"
              role="tab"
              aria-selected={view === v.id}
              onClick={() => pickView(v.id)}
              className={`${TAB_BUTTON_BASE_CLASSES} ${view === v.id ? TAB_BUTTON_ACTIVE_CLASSES : TAB_BUTTON_INACTIVE_CLASSES}`}
            >
              {v.label}
            </button>
          ))}
        </div>
        <div role="tablist" aria-label="ดูรายได้ราย" className={TAB_CONTAINER_CLASSES}>
          {REVENUE_UNITS.map((u) => (
            <button
              key={u.id}
              type="button"
              role="tab"
              aria-selected={unit === u.id}
              onClick={() => pickUnit(u.id)}
              className={`${TAB_BUTTON_BASE_CLASSES} ${unit === u.id ? TAB_BUTTON_ACTIVE_CLASSES : TAB_BUTTON_INACTIVE_CLASSES}`}
            >
              {u.label}
            </button>
          ))}
        </div>
      </div>

      {hasRevenue && view === 'line' && (
        <ul aria-label="สินค้า" className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] font-semibold text-slate-700 dark:text-slate-300">
          {shown.series.map((s) => (
            <li key={s.key} className="flex items-center gap-1.5 min-w-0">
              <span className="w-3 h-0.5 rounded-full shrink-0" style={{ backgroundColor: s.color }} />
              <span className="truncate max-w-[12rem]">{s.name}</span>
              <span className="tabular-nums text-slate-600 dark:text-slate-400">฿{formatBaht(s.total)}</span>
            </li>
          ))}
        </ul>
      )}

      <div
        ref={boxRef}
        className={`relative w-full flex-1 min-h-[80px] select-none touch-pan-y cursor-grab active:cursor-grabbing ${loading ? 'opacity-70' : ''}`}
        onPointerDown={(e) => {
          stopSlide()
          e.currentTarget.setPointerCapture?.(e.pointerId)
          drag.current = { x: e.clientX, lastX: e.clientX, lastT: e.timeStamp, v: 0, moved: false }
        }}
        onPointerMove={(e) => {
          const d = drag.current
          if (!d) {
            if (e.pointerType === 'mouse') setTip(pointAt(e.clientX, e.clientY))
            return
          }
          if (!d.moved && Math.abs(e.clientX - d.x) < TAP_PX) return
          if (!d.moved) setTip(null)
          d.moved = true
          const dt = Math.max(1, e.timeStamp - d.lastT)
          // drag right = further back in time (pos grows), as on a timeline
          moveTo(posRef.current + (e.clientX - d.lastX) / step)
          d.v = 0.8 * ((e.clientX - d.lastX) / dt) + 0.2 * d.v
          d.lastX = e.clientX
          d.lastT = e.timeStamp
        }}
        onPointerUp={(e) => {
          const d = drag.current
          drag.current = null
          if (!d) return
          if (!d.moved) {
            setTip(pointAt(e.clientX, e.clientY))
            return
          }
          // a flick keeps sliding and slows down; a slow release stops where it is
          let v = e.timeStamp - d.lastT > 80 ? 0 : d.v
          if (Math.abs(v) < STOP_SPEED) {
            settle()
            return
          }
          let last = performance.now()
          const frame = (now: number) => {
            const dt = Math.min(64, now - last)
            last = now
            const next = moveTo(posRef.current + (v * dt) / step)
            v *= Math.pow(FRICTION, dt / 16)
            if (Math.abs(v) < STOP_SPEED || next === 0) {
              anim.current = null
              settle()
              return
            }
            anim.current = requestAnimationFrame(frame)
          }
          anim.current = requestAnimationFrame(frame)
        }}
        onPointerCancel={() => {
          drag.current = null
          settle()
        }}
        onPointerLeave={(e) => {
          if (e.pointerType === 'mouse' && !drag.current) setTip(null)
        }}
        onWheel={(e) => {
          // trackpad sideways (or Shift + wheel) slides the strip
          const dx = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.shiftKey ? e.deltaY : 0
          if (!dx) return
          stopSlide()
          setTip(null)
          moveTo(posRef.current - dx / step)
          if (wheelRest.current) clearTimeout(wheelRest.current)
          wheelRest.current = setTimeout(settle, 200)
        }}
      >
        {view === 'amount' && hasRevenue && (
          <ul aria-label={`ยอดเงิน ${shownSpan.rangeLabel}`} className="absolute inset-0 overflow-hidden">
            {drawn.points.map((p, i) => (
              <li
                key={String(p.key)}
                className="absolute top-0 bottom-0 flex flex-col items-center justify-center gap-1 px-0.5 border-l border-dashed border-slate-300 dark:border-slate-700"
                style={{ left: xOf(kOf(i)) - step / 2, width: step }}
              >
                <span className={`${amountText} font-black tabular-nums leading-none ${periodTotals[i] > 0 ? 'text-emerald-700 dark:text-emerald-400' : periodTotals[i] < 0 ? 'text-red-700 dark:text-red-400' : 'text-slate-400 dark:text-slate-500'}`}>
                  ฿{wholeBaht(periodTotals[i])}
                </span>
                <span className="text-[10px] font-semibold text-slate-600 dark:text-slate-400 leading-none">{String(p.label)}</span>
              </li>
            ))}
          </ul>
        )}
        {view === 'line' && (
          <svg width={width} height={height} role="img" aria-label={`รายได้ ${shownSpan.rangeLabel}`} className="block absolute inset-0">
            <defs>
              <clipPath id={clipId}>
                <rect x={padL} y={0} width={innerW} height={height} />
              </clipPath>
            </defs>
            {ticks.map((t, i) => (
              <g key={i}>
                <line x1={padL} x2={width - PAD.right} y1={yAt(t)} y2={yAt(t)} strokeDasharray="3 3" className="stroke-slate-300 dark:stroke-slate-700" />
                <text x={padL - 6} y={yAt(t) + 3} textAnchor="end" className="fill-slate-600 dark:fill-slate-400 text-[10px] tabular-nums">
                  {axisMoney(t)}
                </text>
              </g>
            ))}
            <g clipPath={`url(#${clipId})`}>
              {min < 0 && <line x1={padL} x2={width - PAD.right} y1={yAt(0)} y2={yAt(0)} className="stroke-slate-500" />}
              {drawn.points.map((p, i) =>
                kOf(i) % labelEvery === 0 ? (
                  <text key={String(p.key)} x={xOf(kOf(i))} y={height - 5} textAnchor="middle" className="fill-slate-600 dark:fill-slate-400 text-[10px]">
                    {String(p.label)}
                  </text>
                ) : null
              )}
              {tipPoint && tip && <line x1={xOf(tip.k)} x2={xOf(tip.k)} y1={PAD.top} y2={height - PAD.bottom} className="stroke-slate-400 dark:stroke-slate-500" strokeDasharray="3 3" />}
              {drawn.series.map((s) => (
                <g key={s.key}>
                  <polyline
                    fill="none"
                    stroke={s.color}
                    strokeWidth={2}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                    points={drawn.points.map((p, i) => `${xOf(kOf(i))},${yAt(Number(p[s.key]) || 0)}`).join(' ')}
                  />
                  {drawn.points.map((p, i) => (
                    <circle
                      key={i}
                      cx={xOf(kOf(i))}
                      cy={yAt(Number(p[s.key]) || 0)}
                      r={tip && tip.k === kOf(i) && tip.key === s.key ? 5 : count <= 15 ? 3 : 2}
                      fill={s.color}
                      className="stroke-white dark:stroke-slate-800"
                      strokeWidth={1.5}
                    />
                  ))}
                </g>
              ))}
            </g>
          </svg>
        )}
        {tip && tipSeries && tipPoint && (
          <div
            role="status"
            className="absolute z-10 pointer-events-none px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 shadow-md text-[11px] leading-tight whitespace-nowrap"
            style={{
              left: Math.min(Math.max(xOf(tip.k), 70), width - 70),
              top: Math.max(0, yAt(Number(tipPoint[tipSeries.key]) || 0) - 8),
              transform: 'translate(-50%, -100%)',
            }}
          >
            <div className="font-bold text-slate-800 dark:text-slate-100">{String(tipPoint.label)}</div>
            <div className="flex items-center gap-1.5 text-slate-700 dark:text-slate-200">
              <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: tipSeries.color }} />
              {tipSeries.name}
              <b className="tabular-nums">฿{formatBaht(Number(tipPoint[tipSeries.key]) || 0)}</b>
            </div>
            {drawn.series.length > 1 && (
              <div className="text-slate-600 dark:text-slate-400">
                รวม <b className="tabular-nums text-emerald-700 dark:text-emerald-400">฿{formatBaht(Math.round(tipTotal * 100) / 100)}</b>
              </div>
            )}
          </div>
        )}
        {!hasRevenue && !loading && !failed && (
          <p className="absolute inset-0 flex items-center justify-center text-xs font-semibold text-slate-600 dark:text-slate-400 pointer-events-none">{view === 'amount' ? 'ไม่มีการรับชำระในช่วงนี้' : 'ไม่มีรายได้ในช่วงนี้'}</p>
        )}
        {failed && (
          <div role="alert" className="absolute inset-0 flex items-center justify-center gap-2 bg-white/80 dark:bg-slate-800/80">
            <span className="text-xs font-semibold text-red-700 dark:text-red-400">{failed}</span>
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onPointerUp={(e) => e.stopPropagation()}
              onClick={() => setFailed(null)}
              className={`${ACTION_BUTTON_BASE_CLASSES} ${BUTTON_FUNCTION_COLOURS.open}`}
            >
              ลองใหม่
            </button>
          </div>
        )}
      </div>
    </section>
  )
}

export default BillRevenueChart
