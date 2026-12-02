// @vitest-environment jsdom
import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { lineAuditAction, lineAuditDetail } from '@/features/settings/components/line/line-audit-format'

/**
 * Owner 2026-12-02: ประวัติ › การตรวจสอบ must read in Thai (no codes, no raw data); รายการสินค้า is three columns with a
 * display order per category, a show and a price switch per product, and one บันทึก.
 */

const m = vi.hoisted(() => ({ admin: vi.fn(), save: vi.fn(), toast: vi.fn() }))
vi.mock('@/app/actions/line', () => ({ getLineCatalogAdmin: m.admin, saveLineCatalog: m.save }))
vi.mock('@/lib/contexts/SystemSettingsContext', () => ({ useSystemSettings: () => ({ settings: { business: { businessName: 'ร้าน' } } }) }))
vi.mock('@/components/common/Toast', () => ({ useToast: () => ({ showToast: m.toast }) }))
vi.mock('@/components/common/ConfirmDialogProvider', () => ({ useConfirm: () => vi.fn(async () => true) }))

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

const A = '11111111-2222-4333-8444-0000000000a1'
const B = '11111111-2222-4333-8444-0000000000b1'
const C = '11111111-2222-4333-8444-0000000000c1'
const P1 = '11111111-2222-4333-8444-0000000000d1'
const P2 = '11111111-2222-4333-8444-0000000000d2'
const prod = (id: string, name: string, line_listed = false, line_show_price = false) => ({
  id, name, active: true, line_listed, line_show_price, can_rent: true, can_sell: false, rental_price: 50, sale_price: null, unit: 'ชิ้น',
})
const cats = () => [
  { id: A, name: 'แบบเสา', line_order: 0, line_listed: false, active: true, products: [prod(P1, 'เสา 20'), prod(P2, 'เสา 30')] },
  { id: B, name: 'นั่งร้าน', line_order: 1, line_listed: true, active: true, products: [] },
  { id: C, name: 'แบบคาน', line_order: 0, line_listed: false, active: true, products: [] },
]
const sw = (name: string) => screen.getByRole('switch', { name }) as HTMLInputElement
const saveBtn = () => screen.getByRole('button', { name: 'บันทึก' }) as HTMLButtonElement

describe('รายการสินค้า: three columns, one บันทึก', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    m.admin.mockResolvedValue({ success: true, data: { categories: cats() } })
    m.save.mockResolvedValue({ success: true, data: { categories: 1, products: 2 } })
  })
  afterEach(cleanup)

  async function show() {
    await act(async () => {
      render(<LineCatalogSettings />)
    })
  }

  it('left: the categories in LINE order, each with its display order in front of the name; nothing is saved until บันทึก', async () => {
    await show()
    const names = screen.getAllByRole('switch', { name: /^แสดงหมวด / }).map((s) => s.getAttribute('aria-label'))
    expect(names).toEqual(['แสดงหมวด แบบคาน', 'แสดงหมวด แบบเสา', 'แสดงหมวด นั่งร้าน'])
    expect(screen.getByLabelText('ลำดับการแสดงของหมวด นั่งร้าน')).toBeTruthy()
    expect(saveBtn().disabled).toBe(true)
    expect(screen.queryByRole('switch', { name: 'แสดงราคาในรายการสินค้า' })).toBeNull()
  })

  it('switching a category on shows all its products; price switches per product; บันทึก sends only what changed', async () => {
    await show()
    await act(async () => {
      fireEvent.click(screen.getByText('แบบเสา'))
    })
    expect(sw('แสดง เสา 20').checked).toBe(false)
    expect(sw('แสดงราคา เสา 20').disabled).toBe(true)
    await act(async () => {
      fireEvent.click(sw('แสดงหมวด แบบเสา'))
    })
    expect(sw('แสดง เสา 20').checked).toBe(true)
    expect(sw('แสดง เสา 30').checked).toBe(true)
    await act(async () => {
      fireEvent.click(sw('แสดงราคา เสา 20'))
    })
    expect(saveBtn().disabled).toBe(false)
    await act(async () => {
      fireEvent.click(saveBtn())
    })
    expect(m.save).toHaveBeenCalledWith(
      [{ id: A, listed: true, order: 0 }],
      [
        { id: P1, listed: true, show_price: true },
        { id: P2, listed: true, show_price: false },
      ],
    )
    expect(m.toast).toHaveBeenCalledWith('บันทึกแล้ว', expect.any(String), 'SUCCESS')
  })

  it('เลือกทั้งหมด / ล้างทั้งหมด under the products; คืนค่าที่บันทึกไว้ puts the page back', async () => {
    await show()
    await act(async () => {
      fireEvent.click(screen.getByText('แบบเสา'))
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'เลือกทั้งหมด' }))
    })
    expect(sw('แสดง เสา 30').checked).toBe(true)
    expect(sw('แสดงหมวด แบบเสา').checked).toBe(true)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'ล้างทั้งหมด' }))
    })
    expect(sw('แสดง เสา 30').checked).toBe(false)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'คืนค่าที่บันทึกไว้' }))
    })
    expect(sw('แสดงหมวด แบบเสา').checked).toBe(false)
    expect(saveBtn().disabled).toBe(true)
  })

  it('a refused save says so and keeps the change', async () => {
    m.save.mockResolvedValueOnce({ success: false, error: 'บัญชีนี้ไม่มีสิทธิ์ทำรายการนี้' })
    await show()
    await act(async () => {
      fireEvent.click(sw('แสดงหมวด แบบคาน'))
    })
    await act(async () => {
      fireEvent.click(saveBtn())
    })
    expect(m.toast).toHaveBeenCalledWith('บันทึกไม่สำเร็จ', 'บัญชีนี้ไม่มีสิทธิ์ทำรายการนี้', 'ERROR')
    expect(sw('แสดงหมวด แบบคาน').checked).toBe(true)
  })
})
