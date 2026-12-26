import { THAI_MONTH_SHORT, toLocalDateString } from '@/features/reports/services/report-data-common'

/**
 * กราฟรายได้ หน้าจัดการบิล (owner 2026-12-08): one line per product over days / weeks / months / years; the chart is
 * one long strip dragged freely like a rope (no jump of a whole window). The server sums each period (bills_revenue_chart).
 * A period is counted back from the current one: k = 0 is today / this week / this month / this year, k = 1 the one before.
 */

export type RevenueUnit = 'day' | 'week' | 'month' | 'year'

/** revenue = the bills issued, per product (กราฟเส้น); paid = the money actually taken, no product (ยอดเงิน, owner 2026-12-26). */
export type RevenueSource = 'revenue' | 'paid'

/** How many periods the chart shows across its width. */
export const REVENUE_UNITS: ReadonlyArray<{ id: RevenueUnit; label: string; count: number }> = [
  { id: 'day', label: 'วัน', count: 7 },
  { id: 'week', label: 'สัปดาห์', count: 12 },
  { id: 'month', label: 'เดือน', count: 12 },
  { id: 'year', label: 'ปี', count: 5 },
]

/** The products with the most revenue in the window get their own line; the rest (and fees) are one line. */
export const REVENUE_TOP_PRODUCTS = 5
export const REVENUE_OTHER_KEY = 'other'
export const REVENUE_OTHER_LABEL = 'อื่น ๆ'
const COLOURS = ['#2563eb', '#059669', '#d97706', '#7c3aed', '#db2777']
const OTHER_COLOUR = '#64748b'

/** One server row: period start (YYYY-MM-DD), product id (null = no product), product name, amount. */
export interface RevenueRow {
  b: string
  p: string | null
  n: string | null
  a: number
}

export interface RevenueWindow {
  /** first shop day included, YYYY-MM-DD */
  from: string
  /** first shop day after the window, YYYY-MM-DD */
  to: string
  buckets: Array<{ key: string; label: string }>
  /** e.g. "25 พ.ย. – 8 ธ.ค. 2569" */
  rangeLabel: string
}

export const countOf = (unit: RevenueUnit) => REVENUE_UNITS.find((u) => u.id === unit)?.count ?? 14
const thaiYear = (d: Date) => d.getFullYear() + 543

/** Start of the period that holds `d` (week = Monday, as the server). */
function periodStart(unit: RevenueUnit, d: Date): Date {
  const s = new Date(d.getFullYear(), d.getMonth(), d.getDate())
  if (unit === 'week') s.setDate(s.getDate() - ((s.getDay() + 6) % 7))
  else if (unit === 'month') s.setDate(1)
  else if (unit === 'year') s.setMonth(0, 1)
  return s
}

function addPeriods(unit: RevenueUnit, d: Date, n: number): Date {
  const r = new Date(d)
  if (unit === 'day') r.setDate(r.getDate() + n)
  else if (unit === 'week') r.setDate(r.getDate() + 7 * n)
  else if (unit === 'month') r.setMonth(r.getMonth() + n)
  else r.setFullYear(r.getFullYear() + n)
  return r
}

function bucketLabel(unit: RevenueUnit, d: Date): string {
  if (unit === 'year') return String(thaiYear(d))
  if (unit === 'month') return `${THAI_MONTH_SHORT[d.getMonth()]} ${String(thaiYear(d)).slice(-2)}`
  return `${d.getDate()} ${THAI_MONTH_SHORT[d.getMonth()]}`
}

/** The window `offset` whole windows back from the one ending with the current period (0 = latest). */
export function revenueWindow(unit: RevenueUnit, offset: number, today = new Date()): RevenueWindow {
  return revenueSpan(unit, Math.max(0, offset) * countOf(unit), countOf(unit), today)
}

/** `count` periods, the newest being period `newest` (k), oldest first. */
export function revenueSpan(unit: RevenueUnit, newest: number, count: number, today = new Date()): RevenueWindow {
  const last = addPeriods(unit, periodStart(unit, today), -Math.max(0, Math.floor(newest)))
  const first = addPeriods(unit, last, -(count - 1))
  const end = addPeriods(unit, last, 1)
  const buckets = Array.from({ length: count }, (_, i) => {
    const d = addPeriods(unit, first, i)
    return { key: toLocalDateString(d), label: bucketLabel(unit, d) }
  })
  const lastDay = new Date(end)
  lastDay.setDate(lastDay.getDate() - 1)
  const rangeLabel =
    unit === 'year'
      ? `${thaiYear(first)} – ${thaiYear(last)}`
      : unit === 'month'
        ? `${THAI_MONTH_SHORT[first.getMonth()]} ${thaiYear(first)} – ${THAI_MONTH_SHORT[last.getMonth()]} ${thaiYear(last)}`
        : `${first.getDate()} ${THAI_MONTH_SHORT[first.getMonth()]}${first.getFullYear() === lastDay.getFullYear() ? '' : ` ${thaiYear(first)}`} – ${lastDay.getDate()} ${THAI_MONTH_SHORT[lastDay.getMonth()]} ${thaiYear(lastDay)}`
  return { from: toLocalDateString(first), to: toLocalDateString(end), buckets, rangeLabel }
}

export interface RevenueSeries {
  key: string
  name: string
  color: string
  total: number
}

/**
 * The chart's lines and points: the top products of the window by revenue, then one "อื่น ๆ" line for every other
 * product and the lines without a product. Each point holds every line's amount for that period (0 when none).
 * `fixed` keeps the lines (and their colours) chosen before: while the chart is dragged the lines do not swap.
 */
export function revenueChartData(rows: RevenueRow[], win: RevenueWindow, fixed?: readonly RevenueSeries[]): {
  series: RevenueSeries[]
  points: Array<Record<string, number | string>>
  total: number
} {
  const at = new Map(win.buckets.map((b, i) => [b.key, i]))
  const byProduct = new Map<string, { name: string; total: number }>()
  for (const r of rows) {
    if (!r.p || !at.has(r.b)) continue
    const cur = byProduct.get(r.p) ?? { name: r.n?.trim() || 'สินค้า', total: 0 }
    cur.total += Number(r.a) || 0
    byProduct.set(r.p, cur)
  }
  const top: Array<[string, { name: string; color?: string }]> = fixed
    ? fixed.filter((f) => f.key !== REVENUE_OTHER_KEY).map((f) => [f.key, { name: f.name, color: f.color }])
    : [...byProduct.entries()]
        .filter(([, v]) => v.total > 0)
        .sort((a, b) => b[1].total - a[1].total)
        .slice(0, REVENUE_TOP_PRODUCTS)
  const topIds = new Set(top.map(([id]) => id))
  const keyOf = (r: RevenueRow) => (r.p && topIds.has(r.p) ? r.p : REVENUE_OTHER_KEY)

  const points = win.buckets.map((b) => ({ label: b.label, key: b.key }) as Record<string, number | string>)
  const totals = new Map<string, number>()
  for (const r of rows) {
    const i = at.get(r.b)
    if (i === undefined) continue
    const k = keyOf(r)
    const a = Number(r.a) || 0
    points[i][k] = Math.round(((Number(points[i][k]) || 0) + a) * 100) / 100
    totals.set(k, (totals.get(k) ?? 0) + a)
  }
  const series: RevenueSeries[] = top.map(([id, v], i) => ({ key: id, name: v.name, color: ('color' in v && v.color) || COLOURS[i], total: Math.round((totals.get(id) ?? 0) * 100) / 100 }))
  if (totals.has(REVENUE_OTHER_KEY)) {
    series.push({ key: REVENUE_OTHER_KEY, name: REVENUE_OTHER_LABEL, color: OTHER_COLOUR, total: Math.round(totals.get(REVENUE_OTHER_KEY)! * 100) / 100 })
  }
  for (const p of points) for (const s of series) if (p[s.key] === undefined) p[s.key] = 0
  const total = Math.round(series.reduce((sum, s) => sum + s.total, 0) * 100) / 100
  return { series, points, total }
}
