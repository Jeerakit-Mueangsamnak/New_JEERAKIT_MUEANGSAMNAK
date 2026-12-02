// @vitest-environment jsdom
import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { lineAuditAction, lineAuditDetail } from '@/features/settings/components/line/line-audit-format'

/**
 * Owner 2026-12-02: ประวัติ › การตรวจสอบ must read in Thai (no codes, no raw data); รายการสินค้า orders the categories with
 * ▲ ▼, numbered 1, 2, 3 … in the order LINE shows them.
 */

const m = vi.hoisted(() => ({ admin: vi.fn(), set: vi.fn(), toast: vi.fn() }))
vi.mock('@/app/actions/line', () => ({ getLineCatalogAdmin: m.admin, setLineCatalog: m.set }))
vi.mock('@/components/common/Toast', () => ({ useToast: () => ({ showToast: m.toast }) }))

import { LineCatalogSettings } from '@/features/settings/components/line/LineCatalogSettings'

describe('การตรวจสอบ in Thai', () => {
  it('every action has a Thai name; an unknown one is not shown as a code', () => {
    expect(lineAuditAction('LINE_CATALOG_SET')).toBe('ตั้งค่ารายการสินค้าใน LINE')
    expect(lineAuditAction('LINE_PAY_TAP')).toBe('ลูกค้ากดชำระเงิน')
    expect(lineAuditAction('SOMETHING_NEW')).toBe('การทำงานอื่นของ LINE')
  })

  it('details become short Thai parts; ids and unknown keys are left out', () => {
    expect(lineAuditDetail({ kind: 'CATEGORY', listed: true, order: 3, rows: 1 }, null)).toBe('ประเภท: หมวดสินค้า · แสดงใน LINE: ใช่ · ลำดับ: 3 · จำนวนรายการ: 1')
    expect(lineAuditDetail({ contact_id: '11111111-2222-4333-8444-000000000001', delivery_id: 'x', template: 'SLIP_OWNER_NEW', http_status: 200 }, null)).toBe(
      'ข้อความ: แจ้งเจ้าของเมื่อลูกค้าแนบสลิป · รหัสตอบกลับจาก LINE: 200',
    )
    expect(lineAuditDetail({ template: 'TEST' }, null)).toBe('-')
    expect(lineAuditDetail({ secret_changed: true, token_changed: false }, null)).toBe('เปลี่ยน Channel Secret: ใช่ · เปลี่ยน Access Token: ไม่')
    expect(lineAuditDetail({ status: 'LINKED' }, 'บันทึกอัตโนมัติ')).toBe('เหตุผล: บันทึกอัตโนมัติ · สถานะ: ผูกแล้ว')
    expect(lineAuditDetail({ driver_code: 'D-1' }, null)).toBe('-')
    expect(lineAuditDetail(null, null)).toBe('-')
  })
})

const cat = (id: string, name: string, line_order: number) => ({ id, name, line_order, line_listed: true, active: true, products: [] })
const config = { business: { businessName: 'ร้าน' }, line: { catalog: {} } } as never

describe('รายการสินค้า: category order', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    m.admin.mockResolvedValue({ success: true, data: { categories: [cat('a', 'แบบเสา', 0), cat('b', 'นั่งร้าน', 1), cat('c', 'แบบคาน', 0)] } })
    m.set.mockResolvedValue({ success: true, data: {} })
  })
  afterEach(cleanup)

  it('lists in LINE order (number, then name) and ▼ saves 1, 2, 3 for the categories that move', async () => {
    await act(async () => {
      render(<LineCatalogSettings config={config} setConfig={vi.fn()} />)
    })
    const names = () => screen.getAllByRole('switch', { name: /^แสดงหมวด / }).map((s) => s.getAttribute('aria-label'))
    expect(names()).toEqual(['แสดงหมวด แบบคาน', 'แสดงหมวด แบบเสา', 'แสดงหมวด นั่งร้าน'])
    expect((screen.getByRole('button', { name: 'เลื่อนหมวด แบบคาน ขึ้น' }) as HTMLButtonElement).disabled).toBe(true)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'เลื่อนหมวด แบบคาน ลง' }))
    })
    expect(m.set.mock.calls).toEqual([
      ['CATEGORY', 'a', true, 1],
      ['CATEGORY', 'c', true, 2],
      ['CATEGORY', 'b', true, 3],
    ])
    expect(names()).toEqual(['แสดงหมวด แบบเสา', 'แสดงหมวด แบบคาน', 'แสดงหมวด นั่งร้าน'])
  })

  it('a refused save says so and reads the list again', async () => {
    m.set.mockResolvedValueOnce({ success: false, error: 'บัญชีนี้ไม่มีสิทธิ์ทำรายการนี้' })
    await act(async () => {
      render(<LineCatalogSettings config={config} setConfig={vi.fn()} />)
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'เลื่อนหมวด แบบเสา ลง' }))
    })
    expect(m.toast).toHaveBeenCalledWith('บันทึกไม่สำเร็จ', 'บัญชีนี้ไม่มีสิทธิ์ทำรายการนี้', 'ERROR')
    expect(m.admin).toHaveBeenCalledTimes(2)
  })
})
