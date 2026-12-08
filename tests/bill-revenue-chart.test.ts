import { describe, expect, it } from 'vitest'
import { REVENUE_OTHER_KEY, revenueChartData, revenueSpan, revenueWindow, type RevenueRow } from '@/features/bills/utils/revenue-chart'

/** กราฟรายได้ หน้าจัดการบิล (owner 2026-12-08): windows of days / weeks / months / years, a line per product. */

const today = new Date(2026, 11, 8) // Tue 8 Dec 2026

describe('revenueWindow', () => {
  it('days: the last 7 days up to today (owner 2026-12-08); one step back is the 7 before', () => {
    const w = revenueWindow('day', 0, today)
    expect(w.buckets).toHaveLength(7)
    expect(w.from).toBe('2026-12-02')
    expect(w.to).toBe('2026-12-09')
    expect(w.buckets[6]).toEqual({ key: '2026-12-08', label: '8 ธ.ค.' })
    expect(w.rangeLabel).toBe('2 ธ.ค. – 8 ธ.ค. 2569')
    const back = revenueWindow('day', 1, today)
    expect(back.to).toBe(w.from)
  })

  it('weeks start on Monday, as the server', () => {
    const w = revenueWindow('week', 0, today)
    expect(w.buckets[11].key).toBe('2026-12-07')
    expect(w.to).toBe('2026-12-14')
    expect(w.buckets[0].key).toBe('2026-09-21')
  })

  it('months and years', () => {
    const m = revenueWindow('month', 0, today)
    expect(m.from).toBe('2026-01-01')
    expect(m.to).toBe('2027-01-01')
    expect(m.buckets[11].label).toBe('ธ.ค. 69')
    expect(m.rangeLabel).toBe('ม.ค. 2569 – ธ.ค. 2569')
    const y = revenueWindow('year', 1, today)
    expect(y.from).toBe('2017-01-01')
    expect(y.to).toBe('2022-01-01')
    expect(y.rangeLabel).toBe('2560 – 2564')
  })
})

describe('revenueChartData', () => {
  const win = revenueWindow('day', 0, today)
  const row = (b: string, p: string | null, a: number, n = p): RevenueRow => ({ b, p, n, a })

  it('top 5 products by revenue get a line; the rest and fees are "อื่น ๆ"; totals add up', () => {
    const rows = [
      row('2026-12-08', 'a', 600), row('2026-12-07', 'b', 500), row('2026-12-07', 'c', 400), row('2026-12-06', 'd', 300),
      row('2026-12-06', 'e', 200), row('2026-12-05', 'f', 100), row('2026-12-05', null, 50), row('2026-12-08', 'a', -100),
    ]
    const d = revenueChartData(rows, win)
    expect(d.series.map((s) => s.key)).toEqual(['a', 'b', 'c', 'd', 'e', REVENUE_OTHER_KEY])
    expect(d.series[0].total).toBe(500)
    expect(d.series[5].total).toBe(150)
    expect(d.total).toBe(2050)
    const last = d.points[6]
    expect(last.a).toBe(500)
    expect(last.b).toBe(0)
    expect(d.points[5].b).toBe(500)
  })

  it('rows outside the window are left out; nothing = no lines', () => {
    expect(revenueChartData([row('2026-01-01', 'a', 100)], win)).toMatchObject({ series: [], total: 0 })
    expect(revenueChartData([], win).points).toHaveLength(7)
  })
})

describe('revenueSpan / fixed lines', () => {
  it('a span can start at any period back (free sliding), oldest first', () => {
    const s = revenueSpan('day', 3, 7, today)
    expect(s.buckets[6].key).toBe('2026-12-05')
    expect(s.buckets[0].key).toBe('2026-11-29')
  })

  it('lines chosen before stay (with their colours) while other days are drawn', () => {
    const win = revenueWindow('day', 0, today)
    const rows: RevenueRow[] = [{ b: '2026-12-08', p: 'a', n: 'A', a: 100 }, { b: '2026-12-08', p: 'b', n: 'B', a: 50 }]
    const fixed = revenueChartData(rows, win).series
    const other = revenueChartData([...rows, { b: '2026-12-07', p: 'c', n: 'C', a: 999 }], win, fixed)
    expect(other.series.map((s) => s.key)).toEqual(['a', 'b', REVENUE_OTHER_KEY])
    expect(other.series[0].color).toBe(fixed[0].color)
  })
})
