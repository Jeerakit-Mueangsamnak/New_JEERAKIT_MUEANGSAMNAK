import { rpc } from '@/lib/db/rpc'
import type { RevenueRow, RevenueSource, RevenueUnit } from '@/features/bills/utils/revenue-chart'

/**
 * Amounts per period for the bills page chart (owner only, summed on the server): revenue per product of the bills
 * issued (กราฟเส้น, bills_revenue_chart) or the money actually taken (ยอดเงิน, bills_payment_chart, owner 2026-12-26).
 * Each window read is kept for a minute: going back to a window shows it at once, and a read still running is shared.
 */
const TTL_MS = 60_000
const cache = new Map<string, { rows: RevenueRow[]; at: number }>()
const running = new Map<string, Promise<RevenueRow[]>>()

const RPC_OF: Record<RevenueSource, string> = { revenue: 'bills_revenue_chart', paid: 'bills_payment_chart' }

const keyOf = (source: RevenueSource, unit: RevenueUnit, from: string, to: string) => `${source}|${unit}|${from}|${to}`

/** The rows read before for this window, if any (shown while a newer read runs). */
export function cachedRevenueRows(source: RevenueSource, unit: RevenueUnit, from: string, to: string): { rows: RevenueRow[]; fresh: boolean } | null {
  const hit = cache.get(keyOf(source, unit, from, to))
  return hit ? { rows: hit.rows, fresh: Date.now() - hit.at < TTL_MS } : null
}

export function fetchRevenueRows(source: RevenueSource, unit: RevenueUnit, from: string, to: string): Promise<RevenueRow[]> {
  const key = keyOf(source, unit, from, to)
  const run = running.get(key)
  if (run) return run
  const next = rpc<RevenueRow[] | null>(RPC_OF[source], { p_unit: unit, p_from: from, p_to: to })
    .then((rows) => {
      const list = (Array.isArray(rows) ? rows : []).map((r) => ({ b: String(r.b), p: r.p ?? null, n: r.n ?? null, a: Number(r.a) || 0 }))
      cache.set(key, { rows: list, at: Date.now() })
      return list
    })
    .finally(() => running.delete(key))
  running.set(key, next)
  return next
}

/** Forget every window (sign-out, tests). */
export function clearRevenueChartCache(): void {
  cache.clear()
  running.clear()
}
