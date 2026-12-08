'use client'

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import {
  ACTION_BUTTON_BASE_CLASSES,
  BUTTON_FUNCTION_COLOURS,
  TAB_BUTTON_ACTIVE_CLASSES,
  TAB_BUTTON_BASE_CLASSES,
  TAB_BUTTON_INACTIVE_CLASSES,
  TAB_CONTAINER_CLASSES,
} from '@/components/common/ActionButton'
import { formatBaht } from '@/features/bills/utils/bill-workspace'
import { REVENUE_UNITS, revenueChartData, revenueWindow, type RevenueRow, type RevenueUnit } from '@/features/bills/utils/revenue-chart'
import { cachedRevenueRows, fetchRevenueRows } from '@/features/bills/services/revenue-chart-service'
import { dbErrorMessage } from '@/lib/db/rpc'

/**
 * กราฟรายได้ หน้าจัดการบิล (owner 2026-12-08, in place of the four count cards; owner only): a line per product
 * (the top 5 of the window, the rest as "อื่น ๆ"), by วัน (7 days first) / สัปดาห์ / เดือน / ปี; ‹ › or a swipe moves back and
 * forward. It fills the box it is put in (the page gives it 40% of the height). Pointing at or tapping a point shows that
 * period's amount (owner 2026-12-08).
 */

const MIN_PLOT_HEIGHT = 80
const PAD = { left: 44, right: 10, top: 8, bottom: 20 }
const SWIPE_PX = 50
/** A tap moves less than this; more is a swipe. */
const TAP_PX = 10

const axisMoney = (v: number) => {
  const a = Math.abs(v)
  const s = a >= 1_000_000 ? `${+(a / 1_000_000).toFixed(1)}M` : a >= 1000 ? `${+(a / 1000).toFixed(1)}k` : String(Math.round(a))
  return v < 0 ? `-${s}` : s
}

export function BillRevenueChart() {
  const [unit, setUnit] = useState<RevenueUnit>('day')
  const [offset, setOffset] = useState(0)
  const win = useMemo(() => revenueWindow(unit, offset), [unit, offset])
  const [rows, setRows] = useState<RevenueRow[] | null>(() => cachedRevenueRows(unit, win.from, win.to)?.rows ?? null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [reload, setReload] = useState(0)

  useEffect(() => {
    let alive = true
    const hit = cachedRevenueRows(unit, win.from, win.to)
    setRows(hit?.rows ?? null)
    setError(null)
    if (hit?.fresh) return
    setLoading(true)
    fetchRevenueRows(unit, win.from, win.to)
      .then((r) => alive && setRows(r))
      .catch((e: unknown) => alive && setError(dbErrorMessage(e instanceof Error ? e.message : String(e))))
      .finally(() => alive && setLoading(false))
    return () => {
      alive = false
    }
  }, [unit, win.from, win.to, reload])

  const data = useMemo(() => revenueChartData(rows ?? [], win), [rows, win])

  // the plot is drawn at the real size of its box (text never stretches)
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

  /** The point shown with its amount: period index + line. */
  const [tip, setTip] = useState<{ i: number; key: string } | null>(null)
  useEffect(() => setTip(null), [unit, offset])

  const older = () => setOffset((o) => o + 1)
  const newer = () => setOffset((o) => Math.max(0, o - 1))
  const swipeFrom = useRef<number | null>(null)

  const innerW = width - PAD.left - PAD.right
  const innerH = height - PAD.top - PAD.bottom
  let max = 0
  let min = 0
  for (const p of data.points) for (const s of data.series) {
    const v = Number(p[s.key]) || 0
    if (v > max) max = v
    if (v < min) min = v
  }
  if (max === min) max = min + 100
  const n = data.points.length
  const xAt = (i: number) => PAD.left + (n <= 1 ? innerW / 2 : (i / (n - 1)) * innerW)
  const yAt = (v: number) => PAD.top + ((max - v) / (max - min)) * innerH
  const ticks = [0, 1, 2, 3].map((i) => max - ((max - min) * i) / 3)
  const labelStep = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(innerW / 46))))
  const hasRevenue = data.series.length > 0

  /** The point nearest to where the pointer is: the closest period, then the closest line there. */
  const pointAt = (clientX: number, clientY: number): { i: number; key: string } | null => {
    const el = boxRef.current
    if (!el || !hasRevenue || n === 0) return null
    const r = el.getBoundingClientRect()
    const x = clientX - r.left
    const y = clientY - r.top
    const i = n <= 1 ? 0 : Math.min(n - 1, Math.max(0, Math.round(((x - PAD.left) / innerW) * (n - 1))))
    let best = data.series[0].key
    let gap = Infinity
    for (const s of data.series) {
      const d = Math.abs(yAt(Number(data.points[i][s.key]) || 0) - y)
      if (d < gap) {
        gap = d
        best = s.key
      }
    }
    return { i, key: best }
  }
  const tipSeries = tip ? data.series.find((s) => s.key === tip.key) : undefined
  const tipPoint = tip && tipSeries ? data.points[tip.i] : undefined
  const tipTotal = tipPoint ? data.series.reduce((sum, s) => sum + (Number(tipPoint[s.key]) || 0), 0) : 0

  return (
    <section aria-label="กราฟรายได้" className="h-full min-h-0 p-2 flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex items-baseline gap-2 mr-auto">
          <h2 className="text-xs font-bold text-slate-800 dark:text-slate-200">รายได้</h2>
          <span className="text-sm font-black text-emerald-700 dark:text-emerald-400 tabular-nums">฿{formatBaht(data.total)}</span>
          <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 truncate">{win.rangeLabel}</span>
        </div>
        <div role="tablist" aria-label="ดูรายได้ราย" className={TAB_CONTAINER_CLASSES}>
          {REVENUE_UNITS.map((u) => (
            <button
              key={u.id}
              type="button"
              role="tab"
              aria-selected={unit === u.id}
              onClick={() => {
                setUnit(u.id)
                setOffset(0)
              }}
              className={`${TAB_BUTTON_BASE_CLASSES} ${unit === u.id ? TAB_BUTTON_ACTIVE_CLASSES : TAB_BUTTON_INACTIVE_CLASSES}`}
            >
              {u.label}
            </button>
          ))}
        </div>
        <div className={TAB_CONTAINER_CLASSES}>
          <button type="button" aria-label="ช่วงก่อนหน้า" onClick={older} className={`${TAB_BUTTON_BASE_CLASSES} ${TAB_BUTTON_INACTIVE_CLASSES} px-2`}>
            <ChevronLeft className="w-4 h-4" />
          </button>
          <button
            type="button"
            aria-label="ช่วงถัดไป"
            onClick={newer}
            disabled={offset === 0}
            className={`${TAB_BUTTON_BASE_CLASSES} ${TAB_BUTTON_INACTIVE_CLASSES} px-2 disabled:opacity-40 disabled:cursor-not-allowed`}
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      </div>

      {hasRevenue && (
        <ul aria-label="สินค้า" className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] font-semibold text-slate-700 dark:text-slate-300">
          {data.series.map((s) => (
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
        className={`relative w-full flex-1 min-h-[80px] select-none touch-pan-y ${loading ? 'opacity-60' : ''}`}
        onPointerDown={(e) => {
          swipeFrom.current = e.clientX
        }}
        onPointerMove={(e) => {
          if (e.pointerType === 'mouse' && swipeFrom.current === null) setTip(pointAt(e.clientX, e.clientY))
        }}
        onPointerLeave={(e) => {
          if (e.pointerType === 'mouse') setTip(null)
        }}
        onPointerUp={(e) => {
          if (swipeFrom.current === null) return
          const dx = e.clientX - swipeFrom.current
          swipeFrom.current = null
          // swipe right = further back in time, as on a timeline; a tap shows the nearest point's amount
          if (dx > SWIPE_PX) older()
          else if (dx < -SWIPE_PX) newer()
          else if (Math.abs(dx) < TAP_PX) setTip(pointAt(e.clientX, e.clientY))
        }}
        onPointerCancel={() => {
          swipeFrom.current = null
        }}
      >
        <svg width={width} height={height} role="img" aria-label={`รายได้ ${win.rangeLabel}`} className="block absolute inset-0">
          {ticks.map((t, i) => (
            <g key={i}>
              <line x1={PAD.left} x2={width - PAD.right} y1={yAt(t)} y2={yAt(t)} strokeDasharray="3 3" className="stroke-slate-300 dark:stroke-slate-700" />
              <text x={PAD.left - 6} y={yAt(t) + 3} textAnchor="end" className="fill-slate-600 dark:fill-slate-400 text-[10px] tabular-nums">
                {axisMoney(t)}
              </text>
            </g>
          ))}
          {min < 0 && <line x1={PAD.left} x2={width - PAD.right} y1={yAt(0)} y2={yAt(0)} className="stroke-slate-500" />}
          {data.points.map((p, i) =>
            i % labelStep === 0 || i === n - 1 ? (
              <text key={String(p.key)} x={xAt(i)} y={height - 5} textAnchor="middle" className="fill-slate-600 dark:fill-slate-400 text-[10px]">
                {String(p.label)}
              </text>
            ) : null
          )}
          {tipPoint && tip && <line x1={xAt(tip.i)} x2={xAt(tip.i)} y1={PAD.top} y2={height - PAD.bottom} className="stroke-slate-400 dark:stroke-slate-500" strokeDasharray="3 3" />}
          {data.series.map((s) => (
            <g key={s.key}>
              <polyline
                fill="none"
                stroke={s.color}
                strokeWidth={2}
                strokeLinejoin="round"
                strokeLinecap="round"
                points={data.points.map((p, i) => `${xAt(i)},${yAt(Number(p[s.key]) || 0)}`).join(' ')}
              />
              {data.points.map((p, i) => (
                <circle
                  key={i}
                  cx={xAt(i)}
                  cy={yAt(Number(p[s.key]) || 0)}
                  r={tip && tip.i === i && tip.key === s.key ? 5 : n <= 15 ? 3 : 2}
                  fill={s.color}
                  className="stroke-white dark:stroke-slate-800"
                  strokeWidth={1.5}
                />
              ))}
            </g>
          ))}
        </svg>
        {tip && tipSeries && tipPoint && (
          <div
            role="status"
            className="absolute z-10 pointer-events-none px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 shadow-md text-[11px] leading-tight whitespace-nowrap"
            style={{
              left: Math.min(Math.max(xAt(tip.i), 70), width - 70),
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
            {data.series.length > 1 && (
              <div className="text-slate-600 dark:text-slate-400">
                รวม <b className="tabular-nums text-emerald-700 dark:text-emerald-400">฿{formatBaht(Math.round(tipTotal * 100) / 100)}</b>
              </div>
            )}
          </div>
        )}
        {!hasRevenue && !loading && !error && rows !== null && (
          <p className="absolute inset-0 flex items-center justify-center text-xs font-semibold text-slate-600 dark:text-slate-400 pointer-events-none">ไม่มีรายได้ในช่วงนี้</p>
        )}
        {error && (
          <div role="alert" className="absolute inset-0 flex items-center justify-center gap-2 bg-white/80 dark:bg-slate-800/80">
            <span className="text-xs font-semibold text-red-700 dark:text-red-400">{error}</span>
            <button type="button" onClick={() => setReload((r) => r + 1)} className={`${ACTION_BUTTON_BASE_CLASSES} ${BUTTON_FUNCTION_COLOURS.open}`}>
              ลองใหม่
            </button>
          </div>
        )}
      </div>
    </section>
  )
}

export default BillRevenueChart
