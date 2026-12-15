'use client'

import React, { useEffect, useMemo, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { DataTableFrame, DATA_TABLE_CLASSES, DATA_TABLE_THEAD_CLASSES, DATA_TABLE_TH_CLASSES } from '@/components/common/DataTableFrame'
import { useToast } from '@/components/common/Toast'
import { fetchRecentCustomerActivity } from '@/features/bills/api/bill-repository'
import { formatLocalDateTime } from '@/features/finance/services/finance-storage'
import { useAutoFitPageSize } from '@/lib/hooks/useAutoFitPageSize'
import { formatPhoneNumber } from '@/lib/utils/format'
import type { Customer } from '@/lib/types/rental-pos'

/** The first rows are the customers with the newest bills (owner 2026-12-15: 20 รายการแรก = ผู้ใช้บริการล่าสุด). */
const RECENT_COUNT = 20

interface CustomerListTableProps {
  customers: Customer[]
  onSelect: (customerId: string) => void
}

/**
 * จัดการลูกค้า: every customer in one table, sizes and colours from the shared table settings (same as จัดการบิล).
 * The 20 most recent service users come first (newest bill first), then the rest by customer code.
 */
export function CustomerListTable({ customers, onSelect }: CustomerListTableProps) {
  const { showToast } = useToast()
  const [recent, setRecent] = useState<{ customerId: string; lastAt: string }[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let alive = true
    setLoading(true)
    fetchRecentCustomerActivity(RECENT_COUNT)
      .then((rows) => alive && setRecent(rows))
      .catch((err: unknown) => {
        if (alive) showToast('โหลดลูกค้าที่ใช้บริการล่าสุดไม่สำเร็จ', err instanceof Error ? err.message : 'เกิดข้อผิดพลาด', 'ERROR')
      })
      .finally(() => alive && setLoading(false))
    return () => {
      alive = false
    }
  }, [showToast])

  const rows = useMemo(() => {
    const byId = new Map(customers.map((c) => [c.id, c]))
    const lastAtById = new Map<string, string>()
    const top: Customer[] = []
    for (const r of recent) {
      const c = byId.get(r.customerId)
      if (!c) continue
      top.push(c)
      lastAtById.set(c.id, r.lastAt)
    }
    const rest = customers
      .filter((c) => !lastAtById.has(c.id))
      .sort((a, b) => (a.customerCode || '').localeCompare(b.customerCode || '', 'th', { numeric: true }))
    return [...top, ...rest].map((c) => ({ customer: c, lastAt: lastAtById.get(c.id) }))
  }, [customers, recent])

  // Same row / header heights as the bills table
  const autoFit = useAutoFitPageSize({ totalItems: rows.length, defaultRowHeight: 34, defaultHeaderHeight: 34 })
  const shown = rows.slice(autoFit.startIndex, autoFit.endIndex)

  return (
    <DataTableFrame
      fill
      scrollRef={autoFit.containerRef}
      rowCount={loading ? 0 : rows.length}
      shownCount={loading ? 0 : autoFit.endIndex}
      className="flex-1 min-h-0 min-w-0 rounded-none bg-transparent"
    >
      <table className={`${DATA_TABLE_CLASSES} text-[10px] leading-tight`}>
        <thead className={`${DATA_TABLE_THEAD_CLASSES} border-b border-slate-200 dark:border-slate-700 shadow-sm text-xs`}>
          <tr className="uppercase tracking-wider text-xs">
            <th className={`px-1 w-10 text-center ${DATA_TABLE_TH_CLASSES}`}>ลำดับ</th>
            <th className={`px-1 ${DATA_TABLE_TH_CLASSES}`}>รหัสลูกค้า</th>
            <th className={`px-1 w-full ${DATA_TABLE_TH_CLASSES}`}>ชื่อลูกค้า / ชื่อบริษัท</th>
            <th className={`px-1 ${DATA_TABLE_TH_CLASSES}`}>เบอร์โทร</th>
            <th className={`px-1 ${DATA_TABLE_TH_CLASSES}`}>ใช้บริการล่าสุด</th>
            <th className={`px-1 text-center ${DATA_TABLE_TH_CLASSES}`}>สถานะ</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
          {loading ? (
            <tr data-empty-row="true">
              <td colSpan={6} className="px-4 py-12 text-center text-slate-600 dark:text-slate-400">
                <RefreshCw className="w-5 h-5 animate-spin inline-block" aria-label="กำลังโหลด" />
              </td>
            </tr>
          ) : (
            shown.map(({ customer: c, lastAt }, i) => {
              const suspended = c.isSuspended || c.status === 'INACTIVE'
              return (
                <tr
                  key={c.id}
                  tabIndex={0}
                  onClick={() => onSelect(c.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      onSelect(c.id)
                    }
                  }}
                  className="transition-colors cursor-pointer hover:bg-slate-50/80 dark:hover:bg-slate-700/30 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500"
                >
                  <td className="px-1 py-1.5 text-center font-mono text-slate-600 dark:text-slate-400 tabular-nums">
                    {autoFit.startIndex + i + 1}
                  </td>
                  <td className="px-1 py-1.5 font-bold font-mono text-blue-600 dark:text-blue-400 whitespace-nowrap">
                    {c.customerCode || '-'}
                  </td>
                  <td className="px-1 py-1.5 max-w-0">
                    <span className="block truncate font-bold text-slate-900 dark:text-slate-100" title={c.customerName}>
                      {c.customerName}
                    </span>
                  </td>
                  <td className="px-1 py-1.5 font-mono text-slate-700 dark:text-slate-300 whitespace-nowrap">
                    {formatPhoneNumber(c.phone) || '-'}
                  </td>
                  <td className="px-1 py-1.5 font-mono font-semibold text-slate-700 dark:text-slate-300 whitespace-nowrap">
                    {lastAt ? formatLocalDateTime(lastAt) : '-'}
                  </td>
                  <td className="px-1 py-1.5 text-center whitespace-nowrap">
                    <span
                      className={`inline-flex px-1 sm:px-1.5 py-0.5 rounded-full text-[10px] font-bold whitespace-nowrap ${
                        suspended ? 'bg-red-600 text-white' : 'bg-emerald-700 text-white'
                      }`}
                    >
                      {suspended ? 'ระงับสิทธิ์' : 'ใช้งาน'}
                    </span>
                  </td>
                </tr>
              )
            })
          )}
        </tbody>
      </table>
    </DataTableFrame>
  )
}
