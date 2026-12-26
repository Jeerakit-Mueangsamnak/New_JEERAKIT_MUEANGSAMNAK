// @vitest-environment jsdom
import React from 'react'
vi.mock('@/features/auth/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'owner-fixture', role: 'OWNER' } }) }))
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

/** Bill screen › ส่งทาง LINE (outbox + mock sender) and the customer link code (OA 1:1 chat). */

const BILL = '9d0f2a52-7d1c-4d6e-8f0e-222222222222'
const CUSTOMER = '9d0f2a52-7d1c-4d6e-8f0e-333333333333'
const LINE_USER = 'U' + '5'.repeat(32)

const m = vi.hoisted(() => ({
  rpc: vi.fn(),
  claim: vi.fn(),
  complete: vi.fn(),
  status: 'SENT' as string,
  toast: vi.fn(),
  recipient: vi.fn(),
  send: vi.fn(),
  code: vi.fn(),
  confirm: vi.fn(),
  review: vi.fn(),
  unlink: vi.fn(),
}))

describe('sendBillViaLine (server action)', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.doMock('@/lib/supabase/server', () => ({ createClient: async () => ({ rpc: m.rpc }) }))
    vi.doMock('@/lib/supabase/admin', () => ({
      createAdminClient: () => ({
        from: () => {
          const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: { status: m.status } }) }
          return q
        },
      }),
    }))
    vi.doMock('@/lib/line/supabase-store', () => ({
      createSupabaseLineStore: () => ({ credentials: async () => ({ channelSecret: null, accessToken: null }), claim: m.claim, complete: m.complete }),
    }))
    m.rpc.mockReset()
    m.claim.mockReset()
    m.complete.mockReset()
  })
  afterEach(() => {
    vi.doUnmock('@/lib/supabase/server')
    vi.doUnmock('@/lib/supabase/admin')
    vi.doUnmock('@/lib/line/supabase-store')
  })

  it('queues the bill text for the bill (recipient chosen by the database); live mode runs the sender once', async () => {
    vi.stubEnv('LINE_DELIVERY_MODE', 'live')
    m.rpc.mockResolvedValueOnce({ data: { delivery_id: 'd1', status: 'QUEUED', duplicate: false }, error: null })
    const text = 'สรุปบิลเช่า\nยอดค้าง: 1,500.00'
    m.claim.mockResolvedValueOnce([{ id: 'd1', line_user_id: LINE_USER, messages: [{ type: 'text', text }], attempts: 1, max_attempts: 5, retry_key: '11111111-1111-4111-8111-111111111111' }])
    const { sendBillViaLine } = await import('@/app/actions/line')
    const r = await sendBillViaLine({ billId: BILL, text, idempotencyKey: 'bill-00000001' })
    vi.unstubAllEnvs()
    expect(m.rpc).toHaveBeenCalledWith('line_bill_send', { p_bill_id: BILL, p_text: text, p_idempotency_key: 'bill-00000001' })
    expect(m.complete).toHaveBeenCalledWith('d1', 'SENT', expect.anything())
    expect(r).toEqual({ success: true, data: { delivery_id: 'd1', status: 'SENT', duplicate: false, mode: 'live' } })
  })

  it('mock mode never pushes, so the row stays queued and is not reported as sent', async () => {
    vi.stubEnv('LINE_DELIVERY_MODE', 'mock')
    m.status = 'PENDING'
    m.rpc.mockResolvedValueOnce({ data: { delivery_id: 'd3', status: 'PENDING', duplicate: false }, error: null })
    const { sendBillViaLine } = await import('@/app/actions/line')
    const r = await sendBillViaLine({ billId: BILL, text: 'a', idempotencyKey: 'bill-00000005' })
    vi.unstubAllEnvs()
    m.status = 'SENT'
    expect(m.claim).not.toHaveBeenCalled()
    expect(r.data).toMatchObject({ status: 'PENDING', mode: 'mock' })
  })

  it('a customer without LINE gets a Thai refusal and nothing is sent', async () => {
    m.rpc.mockResolvedValueOnce({ data: null, error: { message: 'LINE_CONTACT_NOT_LINKED' } })
    const { sendBillViaLine } = await import('@/app/actions/line')
    expect(await sendBillViaLine({ billId: BILL, text: 'x', idempotencyKey: 'bill-00000002' })).toEqual({ success: false, error: 'ผู้รับยังไม่ได้ผูก LINE' })
    expect(m.claim).not.toHaveBeenCalled()
  })

  it('Flex Card: the server builds the card (no buttons) and queues it with line_bill_send_card', async () => {
    m.rpc.mockResolvedValueOnce({ data: { delivery_id: 'd9', status: 'PENDING', duplicate: false }, error: null })
    const { sendBillViaLine } = await import('@/app/actions/line')
    const r = await sendBillViaLine({
      billId: BILL,
      text: 'กรุณาชำระ',
      idempotencyKey: 'bill-00000009',
      card: { title: 'แจ้งยอดค้างชำระ', rows: [{ label: 'ยอดค้าง', value: '1,500.00 บาท' }] },
    })
    expect(r.success).toBe(true)
    const [fn, args] = m.rpc.mock.calls[0]
    expect(fn).toBe('line_bill_send_card')
    expect(args.p_messages[0]).toMatchObject({ type: 'flex', altText: 'แจ้งยอดค้างชำระ', contents: { type: 'bubble' } })
    expect(JSON.stringify(args.p_messages)).toContain('1,500.00 บาท')
    expect(JSON.stringify(args.p_messages)).not.toContain('"action"')
  })

  it('designed card (การ์ดบิล LINE, owner 2026-11-12): shop colour header + label + closing line; an unknown colour is refused', async () => {
    m.rpc.mockResolvedValueOnce({ data: { delivery_id: 'd11', status: 'PENDING', duplicate: false }, error: null })
    const { sendBillViaLine } = await import('@/app/actions/line')
    const card = { title: 'บิลเสร็จเรียบร้อย', rows: [{ label: 'เลขที่บิล', value: 'B-0001' }], style: { color: 'green', badge: 'ชำระครบแล้ว', footer: 'ขอบคุณที่ใช้บริการ' } }
    const r = await sendBillViaLine({ billId: BILL, text: '', idempotencyKey: 'bill-00000011', card })
    expect(r.success).toBe(true)
    const [fn, args] = m.rpc.mock.calls[0]
    expect(fn).toBe('line_bill_send_card')
    expect(args.p_messages[0].contents.header.backgroundColor).toBe('#06C755')
    expect(JSON.stringify(args.p_messages)).toContain('ชำระครบแล้ว')
    expect(JSON.stringify(args.p_messages)).toContain('ขอบคุณที่ใช้บริการ')
    expect(JSON.stringify(args.p_messages)).not.toContain('"action"')

    m.rpc.mockReset()
    const bad = await sendBillViaLine({ billId: BILL, text: '', idempotencyKey: 'bill-00000012', card: { ...card, style: { color: '#000000' } } })
    expect(bad.success).toBe(false)
    expect(m.rpc).not.toHaveBeenCalled()
  })

  it('a card without a title never reaches the database', async () => {
    const { sendBillViaLine } = await import('@/app/actions/line')
    const r = await sendBillViaLine({ billId: BILL, text: '', idempotencyKey: 'bill-00000010', card: { title: ' ', rows: [] } })
    expect(r.success).toBe(false)
    expect(m.rpc).not.toHaveBeenCalled()
  })

  it('bad input never reaches the database', async () => {
    const { sendBillViaLine, getBillLineRecipient } = await import('@/app/actions/line')
    expect((await sendBillViaLine({ billId: 'x', text: 'a', idempotencyKey: 'bill-00000003' })).success).toBe(false)
    expect((await sendBillViaLine({ billId: BILL, text: ' ', idempotencyKey: 'bill-00000003' })).success).toBe(false)
    expect((await sendBillViaLine({ billId: BILL, text: 'a', idempotencyKey: 'x' })).success).toBe(false)
    expect((await getBillLineRecipient('x')).success).toBe(false)
    expect(m.rpc).not.toHaveBeenCalled()
  })

  it('if the sender run fails the message stays queued (no false "sent")', async () => {
    m.rpc.mockResolvedValueOnce({ data: { delivery_id: 'd2', status: 'QUEUED', duplicate: false }, error: null })
    vi.stubEnv('LINE_DELIVERY_MODE', 'live')
    m.claim.mockRejectedValueOnce(new Error('db down'))
    const { sendBillViaLine } = await import('@/app/actions/line')
    const r = await sendBillViaLine({ billId: BILL, text: 'a', idempotencyKey: 'bill-00000004' })
    vi.unstubAllEnvs()
    expect(r.data?.status).toBe('QUEUED')
  })
})

describe('LineNotifyModal (bill screen)', () => {
  const bill = { id: BILL, billNo: 'B-0001', customerName: 'สมชาย', returnDate: '10/10/2569', grandTotal: 2500, outstandingAmount: 1500, rentalStatus: 'RENTING' }

  async function open() {
    vi.resetModules()
    vi.doMock('@/components/common/Toast', () => ({ useToast: () => ({ showToast: m.toast }) }))
    vi.doMock('@/components/common/ConfirmDialogProvider', () => ({ useConfirm: () => m.confirm }))
    vi.doMock('@/app/actions/line', () => ({ getBillLineRecipient: m.recipient, sendBillViaLine: m.send, createCustomerLineLinkCode: m.code, confirmLineContactReview: m.review, unlinkLineContact: m.unlink }))
    vi.doMock('qrcode', () => ({ default: { toDataURL: async () => 'data:image/png;base64,QR' } }))
    const { LineNotifyModal } = await import('@/features/bills/components/LineNotifyModal')
    const onClose = vi.fn()
    await act(async () => {
      render(<LineNotifyModal isOpen onClose={onClose} billData={bill} />)
    })
    return onClose
  }
  const sendButton = () => screen.getByRole('button', { name: /ส่งทาง LINE/ }) as HTMLButtonElement
  const linkTab = () => screen.getByRole('tab', { name: /สร้างลิงก์ LINE/ }) as HTMLButtonElement
  const sendReady = () => waitFor(() => expect(sendButton().disabled).toBe(false))

  beforeEach(() => {
    m.toast.mockReset()
    m.recipient.mockReset()
    m.send.mockReset()
    m.code.mockReset()
    m.confirm.mockReset()
    m.review.mockReset()
    m.unlink.mockReset()
    Object.assign(navigator, { clipboard: { writeText: vi.fn(async () => undefined) } })
  })
  afterEach(() => {
    cleanup()
    vi.doUnmock('@/components/common/Toast')
    vi.doUnmock('@/components/common/ConfirmDialogProvider')
    vi.doUnmock('@/app/actions/line')
    vi.doUnmock('qrcode')
  })

  it('no notice box and no "รูปแบบการส่ง" label; the tab bar is [ข้อความ][Flex Card][รูปบิล][สร้างลิงก์ LINE] (owner 2026-11-11, รูปบิล 2026-12-09)', async () => {
    m.recipient.mockResolvedValue({ success: true, data: { state: 'NOT_LINKED', customer_id: CUSTOMER } })
    await open()
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['ข้อความ', 'Flex Card', 'รูปบิล', 'สร้างลิงก์ LINE'])
    expect(screen.queryByText('รูปแบบการส่ง')).toBeNull()
    expect(screen.queryByText(/ยังไม่ได้ผูก LINE กับร้าน/)).toBeNull()
    expect(screen.queryByRole('link', { name: /ไปหน้าลูกค้า/ })).toBeNull()
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('linked customer: "ส่งทาง LINE" sends the stored bill numbers (no recalculation) and closes', async () => {
    m.recipient.mockResolvedValue({ success: true, data: { state: 'LINKED', customer_id: CUSTOMER, display_name: null } })
    m.send.mockResolvedValue({ success: true, data: { delivery_id: 'd1', status: 'SENT', duplicate: false, mode: 'mock' } })
    const onClose = await open()
    expect(m.recipient).toHaveBeenCalledWith(BILL)
    await sendReady()
    expect(linkTab().disabled).toBe(true) // already linked
    fireEvent.click(screen.getByRole('button', { name: /ยอดค้าง/ }))
    await act(async () => {
      fireEvent.click(sendButton())
    })
    const sent = m.send.mock.calls[0][0]
    expect(sent.billId).toBe(BILL)
    expect(sent.text).toContain('ยอดสุทธิ: 2,500')
    expect(sent.text).toContain('ยอดค้าง: 1,500')
    expect(sent.idempotencyKey).toMatch(/^bill-/)
    // test mode must not read like a real send
    expect(m.toast).toHaveBeenCalledWith('โหมดทดสอบ: ยังไม่ได้ส่งถึงลูกค้า', expect.any(String), 'INFO')
    expect(m.toast).not.toHaveBeenCalledWith('ส่งบิลทาง LINE แล้ว', expect.anything(), expect.anything())
    expect(onClose).toHaveBeenCalled()
  })

  it('live mode: SENT is reported as sent to the customer', async () => {
    m.recipient.mockResolvedValue({ success: true, data: { state: 'LINKED', customer_id: CUSTOMER, display_name: null } })
    m.send.mockResolvedValue({ success: true, data: { delivery_id: 'd1', status: 'SENT', duplicate: false, mode: 'live' } })
    await open()
    await sendReady()
    await act(async () => {
      fireEvent.click(sendButton())
    })
    expect(m.toast).toHaveBeenCalledWith('ส่งบิลทาง LINE แล้ว', expect.stringContaining('สมชาย'), 'SUCCESS')
  })

  it('Flex Card (owner 2026-11-05): the bill goes as a card — title, note and the stored bill rows', async () => {
    m.recipient.mockResolvedValue({ success: true, data: { state: 'LINKED', customer_id: CUSTOMER } })
    m.send.mockResolvedValue({ success: true, data: { delivery_id: 'd1', status: 'SENT', duplicate: false, mode: 'live' } })
    await open()
    await sendReady()
    fireEvent.click(screen.getByRole('tab', { name: /Flex Card/ }))
    fireEvent.click(screen.getByRole('button', { name: /ยอดค้าง/ }))
    expect(screen.getByLabelText('ตัวอย่าง Flex Card').textContent).toContain('แจ้งยอดค้างชำระ')
    await act(async () => {
      fireEvent.click(sendButton())
    })
    const sent = m.send.mock.calls[0][0]
    expect(sent.text).toBe('กรุณาชำระยอดค้างหรือติดต่อร้าน')
    expect(sent.card.title).toBe('แจ้งยอดค้างชำระ')
    expect(sent.card.rows).toEqual(
      expect.arrayContaining([
        { label: 'เลขที่บิล', value: 'B-0001' },
        { label: 'ยอดค้าง', value: '1,500.00 บาท' },
      ])
    )
  })

  it('Flex Card with a card designed in Settings: pick it, preview it, send its look with the stored bill rows', async () => {
    const { DEFAULT_SYSTEM_CONFIG } = await import('@/features/settings/services/settings-storage')
    const design = { id: 'c1', name: 'การ์ดบิลเสร็จ', type: 'CLOSED', title: 'บิลเสร็จเรียบร้อย', badge: 'ชำระครบแล้ว', color: 'blue', fields: ['billNo', 'total'], footer: 'ขอบคุณร้าน {ร้าน}' }
    vi.doMock('@/lib/contexts/SystemSettingsContext', () => ({
      useSystemSettings: () => ({ settings: { ...DEFAULT_SYSTEM_CONFIG, business: { ...DEFAULT_SYSTEM_CONFIG.business, businessName: 'JEERAKIT' }, lineBillCards: [design] } }),
    }))
    m.recipient.mockResolvedValue({ success: true, data: { state: 'LINKED', customer_id: CUSTOMER } })
    m.send.mockResolvedValue({ success: true, data: { delivery_id: 'd2', status: 'SENT', duplicate: false, mode: 'live' } })
    await open()
    await sendReady()
    fireEvent.click(screen.getByRole('tab', { name: /Flex Card/ }))
    fireEvent.click(screen.getByRole('radio', { name: /การ์ดบิลเสร็จ/ }))
    expect(screen.getByLabelText('ตัวอย่างการ์ด').textContent).toContain('ขอบคุณร้าน JEERAKIT')
    await act(async () => {
      fireEvent.click(sendButton())
    })
    const sent = m.send.mock.calls[0][0]
    expect(sent.card).toEqual({
      title: 'บิลเสร็จเรียบร้อย',
      rows: [
        { label: 'เลขที่บิล', value: 'B-0001' },
        { label: 'ยอดรวม', value: '2,500.00 บาท' },
      ],
      style: { color: 'blue', badge: 'ชำระครบแล้ว', footer: 'ขอบคุณร้าน JEERAKIT' },
    })
    vi.doUnmock('@/lib/contexts/SystemSettingsContext')
  })

  it('ข้อความ with a saved แม่แบบ for customers: the bill values fill it; staff-only templates are not offered', async () => {
    const { DEFAULT_SYSTEM_CONFIG } = await import('@/features/settings/services/settings-storage')
    const templates = [
      { id: 't1', name: 'แจ้งยอดค้าง', topic: 'OUTSTANDING', groups: ['CUSTOMER'], subject: '', text: 'สวัสดี {ชื่อ} บิล {เลขบิล} ค้าง {ยอดค้าง} คืน {วันที่คืน} — {ร้าน}' },
      { id: 't2', name: 'งานพนักงาน', topic: 'GENERAL', groups: ['STAFF'], subject: '', text: 'x' },
    ]
    vi.doMock('@/lib/contexts/SystemSettingsContext', () => ({
      useSystemSettings: () => ({ settings: { ...DEFAULT_SYSTEM_CONFIG, business: { ...DEFAULT_SYSTEM_CONFIG.business, businessName: 'JEERAKIT' }, lineMessageTemplates: templates } }),
    }))
    m.recipient.mockResolvedValue({ success: true, data: { state: 'LINKED', customer_id: CUSTOMER } })
    m.send.mockResolvedValue({ success: true, data: { delivery_id: 'd3', status: 'SENT', duplicate: false, mode: 'live' } })
    await open()
    await sendReady()
    expect(screen.queryByRole('button', { name: 'งานพนักงาน' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'แจ้งยอดค้าง' }))
    await act(async () => {
      fireEvent.click(sendButton())
    })
    expect(m.send.mock.calls[0][0].text).toBe('สวัสดี สมชาย บิล B-0001 ค้าง 1,500.00 บาท คืน 10/10/2569 — JEERAKIT')
    vi.doUnmock('@/lib/contexts/SystemSettingsContext')
  })

  it('"สรุปบิล" as text sends the summary text', async () => {
    m.recipient.mockResolvedValue({ success: true, data: { state: 'LINKED', customer_id: CUSTOMER } })
    m.send.mockResolvedValue({ success: true, data: { delivery_id: 'd1', status: 'QUEUED', duplicate: false, mode: 'live' } })
    await open()
    await sendReady()
    fireEvent.click(screen.getByRole('button', { name: /สรุปบิล/ }))
    await act(async () => {
      fireEvent.click(sendButton())
    })
    expect(m.send.mock.calls[0][0].text).toBe('สรุปบิลเช่า\nลูกค้า: สมชาย\nเลขที่บิล: B-0001\nสถานะ: กำลังเช่า\nวันครบกำหนด: 10/10/2569\nยอดรวม: 2,500.00\nยอดค้าง: 1,500.00')
    expect(m.toast).toHaveBeenCalledWith('ยังส่งไม่ถึงลูกค้า', expect.any(String), 'INFO')
  })

  it('each preset writes its own message from the stored bill', async () => {
    m.recipient.mockResolvedValue({ success: true, data: { state: 'LINKED', customer_id: CUSTOMER } })
    await open()
    const box = () => (screen.getByRole('textbox') as HTMLTextAreaElement).value
    expect(box()).toContain('ใกล้ครบกำหนดคืน')
    expect(box()).toContain('กำหนดคืน: 10/10/2569')
    fireEvent.click(screen.getByRole('button', { name: /เกินกำหนด/ }))
    expect(box()).toContain('เลยกำหนดคืนสินค้าแล้ว')
    fireEvent.click(screen.getByRole('button', { name: /ยอดค้าง/ }))
    expect(box()).toContain('ยอดค้าง: 1,500')
    expect(box()).toContain('ยอดสุทธิ: 2,500')
    fireEvent.click(screen.getByRole('button', { name: /ปรับแต่งเอง/ }))
    expect(box()).toBe('เรียน คุณ สมชาย\nเรื่อง บิลเลขที่ B-0001\n')
  })

  it('not linked: send is off, copy still works; สร้างลิงก์ LINE asks first, then shows the QR + link window', async () => {
    m.recipient.mockResolvedValue({ success: true, data: { state: 'NOT_LINKED', customer_id: CUSTOMER } })
    m.code.mockResolvedValue({ success: true, data: { code: 'LINK-W8K2', expires_at: new Date(Date.now() + 600000).toISOString(), oaUrl: 'https://line.me/R/oaMessage/x/?LINK-W8K2' } })
    await open()
    await waitFor(() => expect(linkTab().disabled).toBe(false))
    expect(sendButton().disabled).toBe(true)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /คัดลอกไปส่งเอง/ }))
    })
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(expect.stringContaining('B-0001'))

    // the confirm is refused: nothing is made
    m.confirm.mockResolvedValueOnce(false)
    await act(async () => {
      fireEvent.click(linkTab())
    })
    expect(m.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'สร้างลิงก์ผูก LINE', confirmLabel: 'สร้างลิงก์' }))
    expect(m.code).not.toHaveBeenCalled()

    // confirmed: the customer's code is made and its window opens
    m.confirm.mockResolvedValueOnce(true)
    await act(async () => {
      fireEvent.click(linkTab())
    })
    await waitFor(() => expect(m.code).toHaveBeenCalledWith(CUSTOMER))
    expect(await screen.findByAltText(/QR ลิงก์ผูก LINE ของคุณสมชาย/)).toBeTruthy()
    expect((screen.getByLabelText('ลิงก์ผูก LINE') as HTMLInputElement).value).toContain('LINK-W8K2')
    expect(m.send).not.toHaveBeenCalled()
  })

  it('no LINE system yet (database not ready): copy-only, nothing to link', async () => {
    m.recipient.mockResolvedValue({ success: false, error: 'ระบบ LINE ยังไม่พร้อมในฐานข้อมูลนี้' })
    await open()
    await waitFor(() => expect(m.recipient).toHaveBeenCalled())
    expect(sendButton().disabled).toBe(true)
    expect(linkTab().disabled).toBe(true)
    expect((screen.getByRole('button', { name: /คัดลอกไปส่งเอง/ }) as HTMLButtonElement).disabled).toBe(false)
  })
  it('a new customer link waits for the shop: send is off until ยืนยัน ถูกคน; ยกเลิกการผูก undoes a wrong one (owner 2026-11-11)', async () => {
    const waiting = { success: true, data: { state: 'LINKED', customer_id: CUSTOMER, contact_id: 'c-1', display_name: 'Somchai', needs_review: true, typed_name: 'สมชาย', typed_phone: '0812345678' } }
    m.recipient.mockResolvedValue(waiting)
    m.review.mockResolvedValue({ success: true, data: { contact_id: 'c-1' } })
    await open()
    const bar = await screen.findByTestId('line-link-review')
    expect(bar.textContent).toContain('รอร้านตรวจการผูก LINE')
    expect(bar.textContent).toContain('Somchai')
    expect(bar.textContent).toContain('สมชาย 0812345678')
    expect(sendButton().disabled).toBe(true)

    // wrong person: undone after a confirm, then a new link can be made
    m.confirm.mockResolvedValueOnce(true)
    m.unlink.mockResolvedValue({ success: true })
    m.recipient.mockResolvedValue({ success: true, data: { state: 'NOT_LINKED', customer_id: CUSTOMER } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /ยกเลิกการผูก/ }))
    })
    expect(m.unlink).toHaveBeenCalledWith('c-1', 'ร้านตรวจแล้ว ผูกผิดคน')
    await waitFor(() => expect(screen.queryByTestId('line-link-review')).toBeNull())
    await waitFor(() => expect(linkTab().disabled).toBe(false))
  })

  it('ยืนยัน ถูกคน: the check is saved and sending opens', async () => {
    m.recipient.mockResolvedValue({ success: true, data: { state: 'LINKED', customer_id: CUSTOMER, contact_id: 'c-1', needs_review: true } })
    m.review.mockResolvedValue({ success: true, data: { contact_id: 'c-1' } })
    await open()
    await screen.findByTestId('line-link-review')
    m.recipient.mockResolvedValue({ success: true, data: { state: 'LINKED', customer_id: CUSTOMER, contact_id: 'c-1', needs_review: false } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /ยืนยัน ถูกคน/ }))
    })
    expect(m.review).toHaveBeenCalledWith('c-1')
    await sendReady()
    expect(screen.queryByTestId('line-link-review')).toBeNull()
  })
})