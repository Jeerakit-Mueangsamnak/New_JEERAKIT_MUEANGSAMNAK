import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MockLineProvider } from '@/lib/line/mock-provider'
import {
  handleChatImage,
  handleChatImagePostback,
  imagePostbackData,
  parseImagePostback,
  PAY_MARKER,
  type ChatImageStore,
  type ChatImageWho,
} from '@/lib/line/chat-images'
import { cleanReading, readImage, type ImageReading } from '@/lib/line/image-ai'
import { assertValidMessages } from '@/lib/line/messages'
import { customerBillsMessages } from '@/lib/line/role-menu'
import { parseEvent } from '@/lib/line/webhook'
import type { LineMessage } from '@/lib/line/types'

/**
 * Pictures in the shop's LINE chat (owner 2026-12-03): the system knows a slip (to สลิปรอตรวจ on the right bill), the
 * owner's bill / receipt (income / expense when the owner presses บันทึก or fills the form) and anything else (kept for
 * the shop). The AI reading only suggests; without it the chat asks with buttons.
 */
const CONTACT = '11111111-1111-4111-8111-111111111111'
const IMG = '22222222-2222-4222-8222-222222222222'
const B1 = { id: '33333333-3333-4333-8333-333333333333', bill_no: 'BR-0001', balance_due: 1500 }
const B2 = { id: '44444444-4444-4444-8444-444444444444', bill_no: 'BR-0002', balance_due: 800 }
const U = 'U' + 'a'.repeat(32)

const reading = (r: Partial<ImageReading>): ImageReading => ({ type: 'OTHER', amount: null, date: null, bank: null, ref: null, direction: null, category: null, title: null, ...r })

function setup(who: ChatImageWho, ai: ImageReading | null = null) {
  const provider = new MockLineProvider()
  provider.contents.set('900', { bytes: new Uint8Array([1, 2, 3]), contentType: 'image/jpeg' })
  const store = {
    chatImageWho: vi.fn<ChatImageStore['chatImageWho']>(async () => who),
    chatImageSave: vi.fn<ChatImageStore['chatImageSave']>(async () => ({ result: 'OK', id: IMG, duplicate: false })),
    chatImageSort: vi.fn<ChatImageStore['chatImageSort']>(async () => ({ result: 'OK', slip_id: 'x' })),
    chatImageFinance: vi.fn<ChatImageStore['chatImageFinance']>(async () => ({ result: 'OK', doc_no: 'EXP-0007', amount: 1250 })),
    uploadSlip: vi.fn<ChatImageStore['uploadSlip']>(async () => undefined),
    removeSlip: vi.fn<ChatImageStore['removeSlip']>(async () => undefined),
  }
  const sent: LineMessage[][] = []
  const send = async (m: () => LineMessage[]) => {
    const messages = m()
    assertValidMessages(messages)
    sent.push(messages)
  }
  const deps = {
    store,
    provider,
    readImage: vi.fn(async () => ai),
    financeUrl: (p: Record<string, string>) => `https://liff.line.me/x/finance?${new URLSearchParams(p)}`,
    afterQueued: vi.fn(async () => undefined),
  }
  return { store, provider, sent, send, deps }
}
const ev = (extra: Record<string, unknown> = {}) => ({ lineUserId: U, lineMessageId: '900', ...extra })
const quickLabels = (m: LineMessage) => ((m as { quickReply?: { items: Array<{ action: { label: string } }> } }).quickReply?.items ?? []).map((i) => i.action.label)
const quickData = (m: LineMessage, label: string) =>
  ((m as { quickReply?: { items: Array<{ action: { label: string; data?: string } }> } }).quickReply?.items ?? []).find((i) => i.action.label === label)?.action.data

describe('picture buttons (postback data)', () => {
  it('round-trips and refuses anything else', () => {
    for (const p of [
      { i: IMG, a: 'slip' as const },
      { i: IMG, a: 'other' as const },
      { i: IMG, a: 'bill' as const, b: B1.id },
      { i: IMG, a: 'fin' as const, k: 'EXPENSE' as const, m: 1250, c: 'FUEL', ch: 'CASH' },
    ]) {
      expect(parseImagePostback(imagePostbackData(p))).toEqual(p)
      expect(imagePostbackData(p).length).toBeLessThanOrEqual(300)
    }
    expect(parseImagePostback('kind=img&i=nope&a=slip')).toBeNull()
    expect(parseImagePostback(`kind=img&i=${IMG}&a=fin&k=EXPENSE&m=-5&c=FUEL&ch=CASH`)).toBeNull()
    expect(parseImagePostback(`kind=menu&a=pay`)).toBeNull()
  })
})

describe('a linked customer sends a picture', () => {
  const customer = (extra: Partial<ChatImageWho> = {}): ChatImageWho => ({ role: 'CUSTOMER', contact_id: CONTACT, customer_name: 'สมหญิง', bills: [B1], waiting_bill_id: null, paying: false, ...extra })

  it('the AI says slip, one bill owed: kept in the private bucket under the person and sent to สลิปรอตรวจ on that bill', async () => {
    const t = setup(customer(), reading({ type: 'SLIP', amount: 1500, bank: 'KBank' }))
    await handleChatImage(ev(), t.deps, t.send)
    const path = t.store.uploadSlip.mock.calls[0][0]
    expect(path).toMatch(new RegExp(`^${CONTACT}/[0-9a-f-]{36}\\.jpg$`))
    expect(t.store.chatImageWho).toHaveBeenCalledWith(U, PAY_MARKER)
    expect(t.store.chatImageSave).toHaveBeenCalledWith(expect.objectContaining({ lineMessageId: '900', path, kind: 'UNSORTED' }))
    expect(t.store.chatImageSort).toHaveBeenCalledWith(expect.objectContaining({ imageId: IMG, as: 'SLIP', billId: B1.id, amount: 1500 }))
    const owner = t.store.chatImageSort.mock.calls[0][0].ownerMessages as Array<{ text: string }>
    expect(owner[0].text).toContain('สมหญิง')
    expect(t.deps.afterQueued).toHaveBeenCalled()
    expect((t.sent[0][0] as { text: string }).text).toContain('ได้รับสลิปแล้ว (บิล BR-0001)')
  })

  it('no AI and not paying: the chat asks; สลิป with two bills asks which bill; the bill press sends it there', async () => {
    const t = setup(customer({ bills: [B1, B2] }))
    await handleChatImage(ev(), t.deps, t.send)
    expect(t.store.chatImageSort).not.toHaveBeenCalled()
    expect(quickLabels(t.sent[0][0])).toEqual(['สลิปชำระเงิน', 'รูปอื่น'])

    await handleChatImagePostback(U, parseImagePostback(quickData(t.sent[0][0], 'สลิปชำระเงิน'))!, t.deps, t.send)
    expect(quickLabels(t.sent[1][0])).toEqual(['บิล BR-0001', 'บิล BR-0002', 'ไม่ใช่สลิป'])

    await handleChatImagePostback(U, parseImagePostback(quickData(t.sent[1][0], 'บิล BR-0002'))!, t.deps, t.send)
    expect(t.store.chatImageSort).toHaveBeenCalledWith(expect.objectContaining({ as: 'SLIP', billId: B2.id, amount: null }))
  })

  it('right after ชำระเงิน (the pay form open on a bill) a picture is that bill\'s slip without asking', async () => {
    const t = setup(customer({ bills: [B1, B2], waiting_bill_id: B2.id, paying: true }))
    await handleChatImage(ev(), t.deps, t.send)
    expect(t.store.chatImageSort).toHaveBeenCalledWith(expect.objectContaining({ as: 'SLIP', billId: B2.id }))
  })

  it('the amount read picks the one bill with that balance', async () => {
    const t = setup(customer({ bills: [B1, B2] }), reading({ type: 'SLIP', amount: 800 }))
    await handleChatImage(ev(), t.deps, t.send)
    expect(t.store.chatImageSort).toHaveBeenCalledWith(expect.objectContaining({ billId: B2.id, amount: 800 }))
  })

  it('a house plan (the AI says other) is kept for the shop with no question', async () => {
    const t = setup(customer(), reading({ type: 'OTHER' }))
    await handleChatImage(ev(), t.deps, t.send)
    expect(t.store.chatImageSave).toHaveBeenCalledWith(expect.objectContaining({ kind: 'OTHER' }))
    expect(t.store.chatImageSort).not.toHaveBeenCalled()
    expect((t.sent[0][0] as { text: string }).text).toContain('ร้านได้รับรูปแล้ว')
  })

  it('รูปอื่น keeps it for the shop; a refused slip says why', async () => {
    const t = setup(customer())
    await handleChatImagePostback(U, { i: IMG, a: 'other' }, t.deps, t.send)
    expect(t.store.chatImageSort).toHaveBeenCalledWith(expect.objectContaining({ as: 'OTHER' }))
    t.store.chatImageSort.mockResolvedValueOnce({ result: 'TOO_MANY' })
    await handleChatImagePostback(U, { i: IMG, a: 'bill', b: B1.id }, t.deps, t.send)
    expect((t.sent[1][0] as { text: string }).text).toContain('รอร้านตรวจ')
  })
})

describe('other people', () => {
  it('a friend not linked yet: every picture is kept for the shop, one answer for a set of pictures', async () => {
    const t = setup({ role: 'GENERAL', contact_id: CONTACT })
    await handleChatImage(ev({ imageSetLast: false }), t.deps, t.send)
    expect(t.store.chatImageSave).toHaveBeenCalledWith(expect.objectContaining({ kind: 'OTHER' }))
    expect(t.sent).toHaveLength(0)
    await handleChatImage(ev({ imageSetLast: true }), t.deps, t.send)
    expect(t.sent).toHaveLength(1)
  })

  it('staff, a blocked person, or a picture LINE does not give: nothing is kept or answered', async () => {
    for (const who of [{ role: 'STAFF' as const, contact_id: CONTACT }, { role: 'NONE' as const }]) {
      const t = setup(who)
      await handleChatImage(ev(), t.deps, t.send)
      expect(t.store.uploadSlip).not.toHaveBeenCalled()
      expect(t.sent).toHaveLength(0)
    }
    const t = setup({ role: 'CUSTOMER', contact_id: CONTACT, bills: [B1] })
    await handleChatImage(ev({ lineMessageId: '901' }), t.deps, t.send)
    expect(t.store.chatImageSave).not.toHaveBeenCalled()
  })

  it('a picture already kept (LINE sent it twice) is not kept again', async () => {
    const t = setup({ role: 'CUSTOMER', contact_id: CONTACT, bills: [B1] }, reading({ type: 'SLIP', amount: 10 }))
    t.store.chatImageSave.mockResolvedValueOnce({ result: 'OK', id: IMG, duplicate: true })
    await handleChatImage(ev(), t.deps, t.send)
    expect(t.store.removeSlip).toHaveBeenCalled()
    expect(t.store.chatImageSort).not.toHaveBeenCalled()
  })
})

describe('the owner sends a bill / receipt', () => {
  const owner: ChatImageWho = { role: 'OWNER', contact_id: CONTACT }

  it('read by the AI: บันทึก carries the numbers read; แก้ไขก่อนบันทึก opens the form filled in; the press saves it', async () => {
    const t = setup(owner, reading({ type: 'RECEIPT', amount: 1250, direction: 'EXPENSE', category: 'FUEL', title: 'น้ำมันรถส่งของ' }))
    await handleChatImage(ev(), t.deps, t.send)
    const msg = t.sent[0][0] as { template: { text: string; actions: Array<{ label: string; data?: string; uri?: string }> } }
    expect(msg.template.text).toContain('รายจ่าย 1,250.00 บาท')
    expect(msg.template.actions.map((a) => a.label)).toEqual(['บันทึก', 'แก้ไขก่อนบันทึก', 'ไม่ใช่รายการเงิน'])
    expect(msg.template.actions[1].uri).toContain(`img=${IMG}`)
    expect(msg.template.actions[1].uri).toContain('cat=FUEL')
    const press = parseImagePostback(msg.template.actions[0].data)!
    await handleChatImagePostback(U, press, t.deps, t.send)
    expect(t.store.chatImageFinance).toHaveBeenCalledWith(U, IMG, { kind: 'EXPENSE', category: 'FUEL', amount: 1250, channel: 'CASH', note: null })
    expect((t.sent[1][0] as { text: string }).text).toContain('EXP-0007')
  })

  it('no AI: รายรับ / รายจ่าย open the form with the picture; nothing is saved by itself', async () => {
    const t = setup(owner)
    await handleChatImage(ev(), t.deps, t.send)
    const msg = t.sent[0][0] as { template: { actions: Array<{ label: string; uri?: string }> } }
    expect(msg.template.actions.map((a) => a.label)).toEqual(['รายรับ', 'รายจ่าย', 'ไม่ใช่รายการเงิน'])
    expect(msg.template.actions[0].uri).toContain('kind=INCOME')
    expect(t.store.chatImageFinance).not.toHaveBeenCalled()
  })

  it('a saved picture cannot be saved twice', async () => {
    const t = setup(owner)
    t.store.chatImageFinance.mockResolvedValueOnce({ result: 'ALREADY', doc_no: 'EXP-0007' })
    await handleChatImagePostback(U, { i: IMG, a: 'fin', k: 'EXPENSE', m: 10, c: 'GENERAL', ch: 'CASH' }, t.deps, t.send)
    expect((t.sent[0][0] as { text: string }).text).toBe('รูปนี้บันทึกแล้ว EXP-0007')
  })
})

describe('reading a picture (Gemini)', () => {
  const image = { bytes: new Uint8Array([0xff, 0xd8, 1, 2]), contentType: 'image/jpeg' }
  const answer = (json: unknown, status = 200) =>
    new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(json) }] } }] }), { status })

  it('no key: no call, null (the chat asks)', async () => {
    const fetchImpl = vi.fn()
    expect(await readImage(image, { env: {}, fetchImpl })).toBeNull()
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('the key goes in a header (never the address); the answer is cleaned', async () => {
    const fetchImpl = vi.fn(async (_url: string, _init: RequestInit) => answer({ type: 'SLIP', amount: 1500.555, date: '2026-12-03', category: 'NOPE', bank: 'KBank' }))
    const r = await readImage(image, { env: { GEMINI_API_KEY: 'k-123' }, fetchImpl })
    expect(r).toMatchObject({ type: 'SLIP', amount: 1500.56, date: '2026-12-03', category: null, bank: 'KBank' })
    const [url, init] = fetchImpl.mock.calls[0]
    expect(url).toContain('/gemini-flash-latest:generateContent')
    expect(url).not.toContain('k-123')
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('k-123')
  })

  it('a refusal, a full quota or a broken answer = null', async () => {
    expect(await readImage(image, { env: { GEMINI_API_KEY: 'k' }, fetchImpl: async () => new Response('{}', { status: 429 }) })).toBeNull()
    expect(await readImage(image, { env: { GEMINI_API_KEY: 'k' }, fetchImpl: async () => new Response('not json', { status: 200 }) })).toBeNull()
    expect(cleanReading({ type: 'MAYBE' })).toBeNull()
    expect(cleanReading({ type: 'RECEIPT', amount: -3, direction: 'X' })).toMatchObject({ amount: null, direction: null })
  })
})

describe('the chat around it', () => {
  it('ชำระเงิน answers with the camera / photos buttons for the slip', () => {
    const out = customerBillsMessages(
      { result: 'OK', customer_name: 'สมหญิง', owed: 1500, rows: [{ id: B1.id, bill_no: 'BR-0001', grand_total: 1500, balance_due: 1500, return_at: null, due_date: null }] } as never,
      true,
      { shopName: 'ร้าน', phone: null, payUrl: () => null, jobUrl: () => null, appUrl: () => null },
    )
    assertValidMessages(out)
    const last = out[out.length - 1] as { quickReply?: { items: Array<{ action: { type: string } }> } }
    expect(last.quickReply?.items.map((i) => i.action.type)).toEqual(['camera', 'cameraRoll'])
  })

  it('quick reply buttons are checked like LINE does', () => {
    const items = (n: number) => Array.from({ length: n }, () => ({ type: 'action', action: { type: 'camera', label: 'ถ่ายรูป' } }))
    expect(() => assertValidMessages([{ type: 'text', text: 'x', quickReply: { items: items(13) } }])).not.toThrow()
    expect(() => assertValidMessages([{ type: 'text', text: 'x', quickReply: { items: items(14) } }])).toThrow()
    expect(() => assertValidMessages([{ type: 'text', text: 'x', quickReply: { items: [{ type: 'action', action: { type: 'uri', label: 'x', uri: 'https://a' } }] } }])).toThrow()
  })

  it('several pictures sent at once: only the last of the set is marked as the last', () => {
    const base = { webhookEventId: 'e1', timestamp: 1, source: { type: 'user', userId: U }, replyToken: 'r', type: 'message' }
    expect(parseEvent({ ...base, message: { id: '1', type: 'image', imageSet: { id: 's', index: 1, total: 2 } } })?.imageSetLast).toBe(false)
    expect(parseEvent({ ...base, message: { id: '2', type: 'image', imageSet: { id: 's', index: 2, total: 2 } } })?.imageSetLast).toBe(true)
    expect(parseEvent({ ...base, message: { id: '3', type: 'image' } })).not.toHaveProperty('imageSetLast')
  })
})
