// @vitest-environment jsdom
import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { LINE_ALERT_KEYS, validLineAlertPrefs } from '@/lib/line/config'

/**
 * การแจ้งเตือน › พนักงานในระบบ / พนักงานนอกระบบ (owner 2026-12-02): pick one person, switch each LINE notice for that
 * person (due dates with their own lead time), เปิดทั้งหมด / ปิดทั้งหมด / คัดลอกจาก, save one person at a time.
 */

const A = '11111111-2222-4333-8444-0000000000a1'
const B = '11111111-2222-4333-8444-0000000000b2'

const m = vi.hoisted(() => ({
  list: vi.fn(),
  save: vi.fn(),
  toast: vi.fn(),
  confirm: vi.fn(),
  saveSection: vi.fn(),
  other: {} as Record<string, unknown>,
}))

vi.mock('@/app/actions/line', () => ({ listLineAlertPeople: m.list, saveLineAlertPrefs: m.save }))
vi.mock('@/lib/contexts/SystemSettingsContext', () => ({
  useSystemSettings: () => ({ settings: { business: { businessName: 'ร้านทดสอบ' }, line: { templates: {}, other: m.other } }, saveSection: m.saveSection }),
}))
vi.mock('@/components/common/Toast', () => ({ useToast: () => ({ showToast: m.toast }) }))
vi.mock('@/components/common/ConfirmDialogProvider', () => ({ useConfirm: () => m.confirm }))

import { LineStaffAlertsPanel } from '@/features/settings/components/line/LineStaffAlertsPanel'

const people = () => [
  { id: A, code: 'EMP001', name: 'สมชาย', line_name: 'Somchai', alerts: {} },
  { id: B, code: 'EMP002', name: 'สมหญิง', line_name: null, alerts: { LINE_SLIP: { enabled: true }, PAYMENT_DUE: { enabled: true, leadMinutes: 120 } } },
]

async function show(group: 'MEMBERS' | 'STAFF' | 'OWNERS') {
  await act(async () => {
    render(<LineStaffAlertsPanel group={group} />)
  })
}
const sw = (name: string) => screen.getByRole('switch', { name }) as HTMLInputElement
const save = () => screen.getByRole('button', { name: 'บันทึกการแจ้งเตือน' }) as HTMLButtonElement

beforeEach(() => {
  vi.clearAllMocks()
  m.list.mockResolvedValue({ success: true, data: people() })
  m.save.mockImplementation(async (_g: string, _id: string, alerts: unknown) => ({ success: true, data: alerts }))
  m.confirm.mockResolvedValue(true)
})
afterEach(cleanup)

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** left half: the setting by name (its button also reads เปิด / ปิด / ได้รับเสมอ at the end) */
const item = (name: string) => screen.getByRole('button', { name: new RegExp(`^${esc(name)}`) })
const pickItem = async (name: string) => {
  await act(async () => {
    fireEvent.click(item(name))
  })
}

describe('การแจ้งเตือนพนักงาน: one person at a time, settings on the left, the one picked on the right', () => {
  it('opens the first person with everything off; the staff list also shows jobs as always on', async () => {
    await show('STAFF')
    expect(m.list).toHaveBeenCalledWith('STAFF')
    expect(item('ลูกค้าแนบสลิป').textContent).toContain('ปิด')
    expect(item('งานที่สั่งให้').textContent).toContain('ได้รับเสมอ')
    await pickItem('นัดหมาย (งานของตัวเอง)')
    expect(sw('นัดหมาย (งานของตัวเอง)').checked).toBe(false)
    expect(save().disabled).toBe(true)
  })

  it('switching on and saving sends only that person, with what the database accepts', async () => {
    await show('MEMBERS')
    expect(screen.queryByRole('button', { name: /^งานที่สั่งให้/ })).toBeNull()
    await pickItem('ลูกค้ากดชำระเงิน')
    await act(async () => {
      fireEvent.click(sw('ลูกค้ากดชำระเงิน'))
    })
    expect(item('ลูกค้ากดชำระเงิน').textContent).toContain('เปิด')
    expect(save().disabled).toBe(false)
    await act(async () => {
      fireEvent.click(save())
    })
    expect(m.save).toHaveBeenCalledWith('MEMBERS', A, { LINE_PAY_TAP: { enabled: true } })
    expect(validLineAlertPrefs(m.save.mock.calls[0][2])).toBe(true)
    expect(save().disabled).toBe(true)
    expect(m.toast).toHaveBeenCalledWith('บันทึกแล้ว', expect.stringContaining('สมชาย'), 'SUCCESS')
  })

  it('a notice with a due time shows its lead time on the right, off until the notice is on', async () => {
    await show('MEMBERS')
    await pickItem('ยอดค้างชำระ')
    const lead = screen.getByLabelText('แจ้งล่วงหน้า') as HTMLSelectElement
    expect(lead.disabled).toBe(true)
    await act(async () => {
      fireEvent.click(sw('ยอดค้างชำระ'))
    })
    expect((screen.getByLabelText('แจ้งล่วงหน้า') as HTMLSelectElement).disabled).toBe(false)
  })

  it('เปิดทั้งหมด turns every notice on; ปิดทั้งหมด turns them off again', async () => {
    await show('STAFF')
    // the left list: how many settings read "เปิด" at the end ("เปิด" itself ends in "ปิด", so test the whole word)
    const states = () => screen.getAllByRole('button').filter((b) => b.hasAttribute('aria-current') && /เปิด$/.test(b.textContent ?? '')).length
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'เปิดทั้งหมด' }))
    })
    expect(states()).toBe(LINE_ALERT_KEYS.length)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'ปิดทั้งหมด' }))
    })
    expect(states()).toBe(0)
  })

  it('a failed save keeps the change and says why', async () => {
    m.save.mockResolvedValue({ success: false, error: 'ไม่พบพนักงานคนนี้ หรือถูกระงับแล้ว กรุณารีเฟรช' })
    await show('STAFF')
    await pickItem('สินค้าใกล้หมด')
    await act(async () => {
      fireEvent.click(sw('สินค้าใกล้หมด'))
    })
    await act(async () => {
      fireEvent.click(save())
    })
    expect(m.toast).toHaveBeenCalledWith('บันทึกไม่สำเร็จ', 'ไม่พบพนักงานคนนี้ หรือถูกระงับแล้ว กรุณารีเฟรช', 'ERROR')
    expect(sw('สินค้าใกล้หมด').checked).toBe(true)
    expect(save().disabled).toBe(false)
  })

  it('owner page: the main switch and chat commands save at once; no "jobs" row', async () => {
    m.other = { ownerAlerts: { enabled: true } }
    await show('OWNERS')
    expect(m.list).toHaveBeenCalledWith('OWNERS')
    expect(screen.queryByRole('button', { name: /^งานที่สั่งให้/ })).toBeNull()
    expect(item('ลูกค้าแนบสลิป')).toBeTruthy()
    await act(async () => {
      fireEvent.click(sw('รับแจ้งเตือนทาง LINE'))
    })
    expect(m.saveSection).toHaveBeenCalledWith('line', expect.objectContaining({ line: expect.objectContaining({ other: { ownerAlerts: { enabled: false } } }) }))
    await pickItem('เจ้าของพิมพ์สั่งในแชต LINE')
    await act(async () => {
      fireEvent.click(sw('เจ้าของพิมพ์สั่งในแชต LINE'))
    })
    expect(m.saveSection).toHaveBeenLastCalledWith('line', expect.objectContaining({ line: expect.objectContaining({ other: { ownerAlerts: { enabled: true }, ownerCommands: true } }) }))
    m.other = {}
  })

  it('nobody linked: says so; a load error offers ลองใหม่', async () => {
    m.list.mockResolvedValueOnce({ success: true, data: [] })
    await show('MEMBERS')
    expect(screen.getByText('ยังไม่มีพนักงานในระบบที่ผูก LINE')).toBeTruthy()
    cleanup()
    m.list.mockResolvedValueOnce({ success: false, error: 'บัญชีนี้ไม่มีสิทธิ์ทำรายการนี้' })
    await show('STAFF')
    expect(screen.getByText('บัญชีนี้ไม่มีสิทธิ์ทำรายการนี้')).toBeTruthy()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'ลองใหม่' }))
    })
    expect(item('ลูกค้าแนบสลิป')).toBeTruthy()
  })
})

describe('validLineAlertPrefs (same rules as the database)', () => {
  it('accepts known notices with their own fields only', () => {
    expect(validLineAlertPrefs({ PAYMENT_DUE: { enabled: true, leadMinutes: 120, repeatDays: 2 }, LOW_STOCK: { enabled: false } })).toBe(true)
    expect(validLineAlertPrefs({ SECRET: { enabled: true } })).toBe(false)
    expect(validLineAlertPrefs({ LOW_STOCK: { enabled: true, leadMinutes: 60 } })).toBe(false)
    expect(validLineAlertPrefs({ PAYMENT_DUE: { enabled: true, leadMinutes: 3 } })).toBe(false)
    expect(validLineAlertPrefs({ RENTAL_DUE_TODAY: { enabled: 'yes' } })).toBe(false)
    expect(validLineAlertPrefs([])).toBe(false)
  })
})
