// @vitest-environment jsdom
import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { revenueWindow } from '@/features/bills/utils/revenue-chart'

/** กราฟรายได้ (owner 2026-12-08): 7 days first, ‹ › moves the window, a tap on a point shows its amount. */

const m = vi.hoisted(() => ({ rpc: vi.fn() }))
vi.mock('@/lib/db/rpc', () => ({ rpc: m.rpc, dbErrorMessage: (s: string) => s }))

import { BillRevenueChart } from '@/features/bills/components/BillRevenueChart'
import { clearRevenueChartCache } from '@/features/bills/services/revenue-chart-service'

afterEach(() => {
  cleanup()
  clearRevenueChartCache()
  vi.clearAllMocks()
})

describe('BillRevenueChart', () => {
  it('opens on the last 7 days, shows the total, and ‹ asks the 7 days before', async () => {
    const w = revenueWindow('day', 0)
    m.rpc.mockResolvedValue([{ b: w.buckets[6].key, p: 'a', n: 'นั่งร้าน', a: 1200 }])
    await act(async () => {
      render(<BillRevenueChart />)
    })
    expect(m.rpc).toHaveBeenCalledWith('bills_revenue_chart', { p_unit: 'day', p_from: w.from, p_to: w.to })
    expect(screen.getAllByText('฿1,200.00').length).toBeGreaterThan(0)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'ช่วงก่อนหน้า' }))
    })
    expect(m.rpc).toHaveBeenLastCalledWith('bills_revenue_chart', { p_unit: 'day', p_from: revenueWindow('day', 1).from, p_to: w.from })
  })

  it('a tap on the plot shows the nearest point: day, product and amount', async () => {
    const w = revenueWindow('day', 0)
    m.rpc.mockResolvedValue([{ b: w.buckets[6].key, p: 'a', n: 'นั่งร้าน', a: 1200 }])
    await act(async () => {
      render(<BillRevenueChart />)
    })
    const plot = screen.getByRole('img').parentElement!
    // far right of the plot = the last day
    await act(async () => {
      fireEvent.pointerDown(plot, { clientX: 2000, clientY: 0 })
      fireEvent.pointerUp(plot, { clientX: 2000, clientY: 0 })
    })
    const tip = screen.getByRole('status')
    expect(tip.textContent).toContain(w.buckets[6].label)
    expect(tip.textContent).toContain('นั่งร้าน')
    expect(tip.textContent).toContain('฿1,200.00')
  })
})
