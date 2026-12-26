// @vitest-environment jsdom
import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { revenueSpan, revenueWindow } from '@/features/bills/utils/revenue-chart'

/** กราฟรายได้ (owner 2026-12-08): 7 days first, dragged freely like a rope, a tap on a point shows its amount. */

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
  it('opens on the last 7 days with the total; dragging slides it freely and reads older days before they show', async () => {
    const w = revenueWindow('day', 0)
    m.rpc.mockResolvedValue([{ b: w.buckets[6].key, p: 'a', n: 'นั่งร้าน', a: 1200 }])
    await act(async () => {
      render(<BillRevenueChart />)
    })
    // one read of 4 windows (28 days) from today back
    const first = revenueSpan('day', 0, 28)
    expect(m.rpc).toHaveBeenCalledWith('bills_revenue_chart', { p_unit: 'day', p_from: first.from, p_to: first.to })
    expect(screen.getByText(w.rangeLabel)).toBeTruthy()
    expect(screen.getAllByText('฿1,200.00').length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: 'ช่วงก่อนหน้า' })).toBeNull()

    // the plot is 240 px here (jsdom): 186 px for 7 days, one day ≈ 26.6 px; 40 px ≈ 1.5 days → 2 days back, not a whole week
    const plot = screen.getByRole('img').parentElement!
    await act(async () => {
      fireEvent.pointerDown(plot, { clientX: 100, clientY: 50 })
      fireEvent.pointerMove(plot, { clientX: 140, clientY: 50 })
    })
    expect(screen.getByText(revenueSpan('day', 2, 7).rangeLabel)).toBeTruthy()
    // one day at a time: the dates on the plot sit on whole days (the last day's centre stays on its slot)
    await act(async () => {
      fireEvent.pointerMove(plot, { clientX: 150, clientY: 50 })
    })
    expect(screen.getByText(revenueSpan('day', 2, 7).rangeLabel)).toBeTruthy()
    await act(async () => {
      fireEvent.pointerMove(plot, { clientX: 160, clientY: 50 })
    })
    expect(screen.getByText(revenueSpan('day', 2, 7).rangeLabel)).toBeTruthy()
    await act(async () => {
      fireEvent.pointerMove(plot, { clientX: 170, clientY: 50 })
    })
    expect(screen.getByText(revenueSpan('day', 3, 7).rangeLabel)).toBeTruthy()
    // far back: the next 28 days are read
    await act(async () => {
      fireEvent.pointerMove(plot, { clientX: 900, clientY: 50 })
    })
    const second = revenueSpan('day', 28, 28)
    expect(m.rpc).toHaveBeenCalledWith('bills_revenue_chart', { p_unit: 'day', p_from: second.from, p_to: second.to })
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

  it('ยอดเงิน shows the money taken each day (owner 2026-12-26): its own read, header รับชำระ, no product list', async () => {
    const w = revenueWindow('day', 0)
    m.rpc.mockImplementation(async (name: string) =>
      name === 'bills_payment_chart'
        ? [{ b: w.buckets[6].key, p: null, n: null, a: 5764 }, { b: w.buckets[5].key, p: null, n: null, a: -500 }]
        : [{ b: w.buckets[6].key, p: 'a', n: 'นั่งร้าน', a: 3400 }]
    )
    await act(async () => {
      render(<BillRevenueChart />)
    })
    expect(screen.getByRole('heading', { name: 'รายได้' })).toBeTruthy()
    expect(screen.getByRole('list', { name: 'สินค้า' })).toBeTruthy()
    await act(async () => {
      fireEvent.click(screen.getByRole('tab', { name: 'ยอดเงิน' }))
    })
    const first = revenueSpan('day', 0, 28)
    expect(m.rpc).toHaveBeenCalledWith('bills_payment_chart', { p_unit: 'day', p_from: first.from, p_to: first.to })
    expect(screen.getByRole('heading', { name: 'รับชำระ' })).toBeTruthy()
    expect(screen.queryByRole('list', { name: 'สินค้า' })).toBeNull()
    // the period total: 5,764 − 500
    expect(screen.getByText('฿5,264.00')).toBeTruthy()
    expect(screen.getByText('฿5,764')).toBeTruthy()
    expect(screen.getByText('฿-500').className).toContain('text-red-700')
    expect(screen.queryByText('฿3,400')).toBeNull()
    // back to กราฟเส้น: revenue as before
    await act(async () => {
      fireEvent.click(screen.getByRole('tab', { name: 'กราฟเส้น' }))
    })
    expect(screen.getByRole('heading', { name: 'รายได้' })).toBeTruthy()
    expect(screen.getAllByText('฿3,400.00').length).toBeGreaterThan(0)
  })

  it('every read stays within what the server takes (4000 days), years too; the clip id is a plain id', async () => {
    m.rpc.mockResolvedValue([])
    await act(async () => {
      render(<BillRevenueChart />)
    })
    for (const name of ['สัปดาห์', 'เดือน', 'ปี']) {
      await act(async () => {
        fireEvent.click(screen.getByRole('tab', { name }))
      })
    }
    for (const [, a] of m.rpc.mock.calls as Array<[string, { p_from: string; p_to: string }]>) {
      expect((Date.parse(a.p_to) - Date.parse(a.p_from)) / 86_400_000).toBeLessThanOrEqual(4000)
    }
    expect(m.rpc.mock.calls.some(([, a]) => a.p_unit === 'year')).toBe(true)
    const clip = document.querySelector('clipPath')!
    expect(clip.id).toMatch(/^[a-zA-Z0-9_-]+$/)
  })
})
