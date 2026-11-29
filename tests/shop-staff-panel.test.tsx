// @vitest-environment jsdom
import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { DbError } from '@/lib/db/rpc'

/** LINE › สมาชิก · พนักงาน › รายชื่อพนักงาน (owner 2026-11-29): staff without an app account, own EMP code, LINE like a customer. */
const m = vi.hoisted(() => ({
  toast: vi.fn(),
  confirm: vi.fn(async () => true),
  rows: [] as Array<Record<string, unknown>>,
  rpc: vi.fn(),
  code: vi.fn(),
  unlink: vi.fn(),
}))
vi.mock('@/components/common/Toast', () => ({ useToast: () => ({ showToast: m.toast }) }))
vi.mock('@/components/common/ConfirmDialogProvider', () => ({
  useConfirm: () => m.confirm,
  useNotice: () => vi.fn(async () => undefined),
  useAskText: () => vi.fn(async () => null),
}))
vi.mock('@/lib/db/rpc', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/db/rpc')>()), rpc: m.rpc }))
vi.mock('@/app/actions/line', () => ({ createStaffLineLinkCode: m.code, unlinkLineContact: m.unlink }))
vi.mock('@/features/settings/hooks/useAutoRefresh', () => ({
  useAutoRefresh: (load: () => void) => React.useEffect(() => void load(), [load]),
}))

import { ShopStaffPanel } from '@/features/settings/components/ShopStaffPanel'

const ID = '11111111-1111-4111-8111-111111111111'
const ID2 = '22222222-2222-4222-8222-222222222222'

describe('รายชื่อพนักงาน (no app account)', () => {
  beforeEach(() => {
    m.rows = [{ id: ID, staff_code: 'EMP001', name: 'สมชาย', phone: '0811111111', active: true, contact: null }]
    m.rpc.mockReset()
    m.rpc.mockImplementation(async (fn: string, args: Record<string, unknown>) => {
      if (fn === 'shop_staff_list') return m.rows
      if (fn === 'shop_staff_save') {
        const row = { id: ID2, staff_code: 'EMP002', name: args.p_name, phone: args.p_phone, active: true, contact: null }
        m.rows = [...m.rows, row]
        return row
      }
      if (fn === 'shop_staff_delete') throw new DbError('STAFF_IN_USE: 1', '23503')
      if (fn === 'shop_staff_set_active') {
        m.rows = m.rows.map((r) => (r.id === args.p_id ? { ...r, active: args.p_active } : r))
        return {}
      }
      return null
    })
    m.code.mockResolvedValue({
      success: true,
      data: { code: 'LINK-ABCDEFGHJK', expires_at: new Date(Date.now() + 600_000).toISOString(), oaUrl: 'https://line.me/R/oaMessage/%40shop/?LINK-ABCDEFGHJK' },
    })
  })
  afterEach(cleanup)

  it('shows each staff member with their own code and LINE state; a new one gets EMP002 and a link at once', async () => {
    render(<ShopStaffPanel />)
    const row = (await screen.findByText('EMP001')).closest('tr') as HTMLElement
    expect(within(row).getByText('ยังไม่ผูก')).toBeDefined()
    fireEvent.change(screen.getByLabelText('ชื่อ-นามสกุลพนักงาน'), { target: { value: 'สมหญิง' } })
    fireEvent.change(screen.getByLabelText('เบอร์โทร'), { target: { value: '0822222222' } })
    fireEvent.click(screen.getByRole('button', { name: 'บันทึกและสร้างลิงก์' }))
    await waitFor(() => expect(m.rpc).toHaveBeenCalledWith('shop_staff_save', { p_id: null, p_name: 'สมหญิง', p_phone: '0822222222' }))
    expect(await screen.findByText('EMP002')).toBeDefined()
    await waitFor(() => expect(screen.getByTestId('staff-line-code').textContent).toBe('LINK-ABCDEFGHJK'))
    expect(m.code).toHaveBeenCalledWith(ID2)
    expect(screen.getByAltText(/QR ลิงก์ผูก LINE/)).toBeDefined()
  })

  it('a link waiting for the shop says so; an empty name is refused without a save', async () => {
    m.rows = [{ ...m.rows[0], contact: { id: 'c1', display_name: 'Somchai', typed_name: 'สมชาย', typed_phone: '0811111111', line_handle: null, needs_review: true } }]
    render(<ShopStaffPanel />)
    const row = (await screen.findByText('EMP001')).closest('tr') as HTMLElement
    expect(within(row).getByText('รอร้านตรวจ')).toBeDefined()
    expect(within(row).getByText(/LINE "Somchai"/)).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: 'บันทึกและสร้างลิงก์' }))
    expect(m.toast).toHaveBeenCalledWith('กรุณาใส่ชื่อพนักงาน', undefined, 'ERROR')
    expect(m.rpc).not.toHaveBeenCalledWith('shop_staff_save', expect.anything())
  })

  it('a load failure is shown', async () => {
    m.rpc.mockRejectedValue(new Error('โหลดไม่สำเร็จ'))
    render(<ShopStaffPanel />)
    expect((await screen.findByRole('alert')).textContent).toContain('โหลดไม่สำเร็จ')
  })
})
