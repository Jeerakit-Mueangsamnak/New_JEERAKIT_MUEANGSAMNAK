import type { ImageReading } from './image-ai'
import { menuData } from './role-menu'
import { textMessage, type TemplateOverrides } from './templates'
import type { LineMessage, LineProvider, LineQuickReply } from './types'

/**
 * Pictures sent in the shop's LINE chat (owner 2026-12-03): the system knows what each one is for.
 *   - a linked customer: a transfer slip goes to สลิปรอตรวจ on the bill it pays (the same item as the pay form; a
 *     member still approves it). Right after ชำระเงิน (or with the pay form open) a picture is a slip without asking.
 *     Several bills owed: the customer taps which one. Anything else (a house plan, a site photo) is kept on the
 *     person's page and the shop is told.
 *   - the owner: a bill / receipt / slip becomes an income or expense entry when the owner presses บันทึก (the
 *     numbers read from the picture) or fills the LINE finance form (opened with them filled in).
 *   - a friend not linked yet: every picture is kept for the shop.
 * The AI reading (image-ai.ts, when the shop set a key) only decides what the picture is and reads the numbers;
 * without it, or when it cannot tell, the chat asks with buttons. Money is never saved by the reading alone.
 */

export type ChatImageRole = 'OWNER' | 'STAFF' | 'CUSTOMER' | 'GENERAL' | 'NONE'
export interface ChatImageBill {
  id: string
  bill_no: string | null
  balance_due: number
}
export interface ChatImageWho {
  role: ChatImageRole
  contact_id?: string
  customer_name?: string | null
  bills?: ChatImageBill[]
  /** the bill whose pay form is open without a picture */
  waiting_bill_id?: string | null
  /** pressed ชำระเงิน / opened the pay form in the last 30 minutes */
  paying?: boolean
}
export interface ChatImageFinanceEntry {
  kind: 'INCOME' | 'EXPENSE'
  category: string
  amount: number
  channel: string
  note: string | null
}
export type ChatImageResult = { result: string; id?: string; duplicate?: boolean; slip_id?: string; kind?: string; doc_no?: string; amount?: number }

export interface ChatImageStore {
  chatImageWho(lineUserId: string, payMarker: string): Promise<ChatImageWho>
  chatImageSave(input: { lineUserId: string; lineMessageId: string; path: string; kind: 'UNSORTED' | 'OTHER'; reading: ImageReading | null }): Promise<ChatImageResult>
  chatImageSort(input: { lineUserId: string; imageId: string; as: 'SLIP' | 'OTHER'; billId: string | null; amount: number | null; ownerMessages: unknown[] | null }): Promise<ChatImageResult>
  chatImageFinance(lineUserId: string, imageId: string, entry: ChatImageFinanceEntry): Promise<ChatImageResult>
  uploadSlip(path: string, bytes: Uint8Array, contentType: string): Promise<void>
  removeSlip(path: string): Promise<void>
}

export interface ChatImageDeps {
  store: Partial<ChatImageStore>
  provider: LineProvider
  templates?: TemplateOverrides
  /** reads the picture (Gemini); missing or null = the chat asks */
  readImage?: (image: { bytes: Uint8Array; contentType: string }) => Promise<ImageReading | null>
  /** the LINE finance form (LIFF), filled in */
  financeUrl?: (params: Record<string, string>) => string | null
  /** push what was queued for the owner now (live LINE only) */
  afterQueued?: () => Promise<void>
}

type Send = (messages: () => LineMessage[]) => Promise<void>

/** What the ชำระเงิน press of the customer menu is recorded as (line_messages.text of that postback). */
export const PAY_MARKER = menuData({ a: 'pay' })

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }
const INCOME_CATEGORY = 'รายรับอื่นๆ'

export type ImagePostback =
  | { i: string; a: 'slip' | 'other' }
  | { i: string; a: 'bill'; b: string }
  | { i: string; a: 'fin'; k: 'INCOME' | 'EXPENSE'; m: number; c: string; ch: string }

export function imagePostbackData(p: ImagePostback): string {
  const params: Record<string, string> = { kind: 'img', i: p.i, a: p.a }
  if (p.a === 'bill') params.b = p.b
  if (p.a === 'fin') Object.assign(params, { k: p.k, m: p.m.toFixed(2), c: p.c, ch: p.ch })
  return new URLSearchParams(params).toString()
}

export function parseImagePostback(data: string | null | undefined): ImagePostback | null {
  if (!data) return null
  const p = new URLSearchParams(data)
  const i = p.get('i') ?? ''
  const a = p.get('a')
  if (p.get('kind') !== 'img' || !UUID.test(i)) return null
  if (a === 'slip' || a === 'other') return { i, a }
  const b = p.get('b') ?? ''
  if (a === 'bill' && UUID.test(b)) return { i, a, b }
  const k = p.get('k')
  const m = Number(p.get('m'))
  const c = (p.get('c') ?? '').trim()
  const ch = p.get('ch') ?? ''
  if (a === 'fin' && (k === 'INCOME' || k === 'EXPENSE') && Number.isFinite(m) && m > 0 && c && c.length <= 100 && /^[A-Z]{2,10}$/.test(ch)) return { i, a, k, m, c, ch }
  return null
}

const baht = (n: number) => n.toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const text = (t: string, quickReply?: LineQuickReply): LineMessage => (quickReply ? { type: 'text', text: t, quickReply } : { type: 'text', text: t })
const quick = (items: Array<{ label: string; data: string }>): LineQuickReply => ({
  items: items.slice(0, 13).map((x) => ({ type: 'action', action: { type: 'postback', label: x.label.slice(0, 20), data: x.data, displayText: x.label } })),
})
const SLIP_FAIL: Record<string, string> = {
  NOT_PAYABLE: 'บิลนี้ไม่มียอดค้างชำระแล้ว ร้านได้รับรูปแล้ว',
  TOO_MANY: 'มีสลิปรอร้านตรวจหลายใบแล้ว กรุณารอร้านตรวจก่อน',
  SUSPENDED: 'สิทธิ์การใช้งานนี้ถูกระงับ กรุณาติดต่อร้าน',
}
const RECEIVED_OTHER = 'ร้านได้รับรูปแล้ว จะติดต่อกลับโดยเร็วที่สุด'

/** The bill a slip pays without asking: the open pay form, the only bill owed, or the one whose balance is the amount read. */
function slipBill(who: ChatImageWho, amount: number | null): ChatImageBill | null {
  const bills = who.bills ?? []
  const waiting = bills.find((b) => b.id === who.waiting_bill_id)
  if (waiting) return waiting
  if (bills.length === 1) return bills[0]
  if (amount !== null) {
    const same = bills.filter((b) => Math.abs(b.balance_due - amount) < 0.005)
    if (same.length === 1) return same[0]
  }
  return null
}

function billQuestion(imageId: string, bills: ChatImageBill[]): LineMessage {
  return text(
    `สลิปนี้ชำระบิลไหน\n${bills.map((b) => `บิล ${b.bill_no || '-'} · ค้าง ${baht(b.balance_due)} บาท`).join('\n')}`,
    quick([
      ...bills.slice(0, 12).map((b) => ({ label: `บิล ${b.bill_no || '-'}`, data: imagePostbackData({ i: imageId, a: 'bill', b: b.id }) })),
      { label: 'ไม่ใช่สลิป', data: imagePostbackData({ i: imageId, a: 'other' }) },
    ]),
  )
}

async function recordSlip(
  lineUserId: string,
  imageId: string,
  bill: ChatImageBill,
  amount: number | null,
  who: ChatImageWho,
  deps: ChatImageDeps,
  send: Send,
): Promise<void> {
  const s = deps.store
  if (!s.chatImageSort) return
  const paid = amount !== null && amount <= bill.balance_due ? amount : bill.balance_due
  let ownerMessages: unknown[] | null
  try {
    ownerMessages = [textMessage('SLIP_OWNER_NEW', { ชื่อลูกค้า: who.customer_name || '-', เลขบิล: bill.bill_no || '-', ยอดเงิน: baht(paid) }, deps.templates)]
  } catch {
    ownerMessages = null
  }
  const r = await s.chatImageSort({ lineUserId, imageId, as: 'SLIP', billId: bill.id, amount, ownerMessages })
  if (r.result === 'OK') {
    await deps.afterQueued?.().catch(() => undefined)
    return send(() => [text(`ได้รับสลิปแล้ว (บิล ${bill.bill_no || '-'}) ร้านจะตรวจและแจ้งผลทาง LINE นี้`)])
  }
  if (r.result === 'ALREADY') return send(() => [text('รูปนี้ส่งให้ร้านแล้ว')])
  if (r.result === 'NOT_PAYABLE') await s.chatImageSort({ lineUserId, imageId, as: 'OTHER', billId: null, amount: null, ownerMessages: null })
  return send(() => [text(SLIP_FAIL[r.result] ?? 'ส่งสลิปไม่สำเร็จ กรุณาลองใหม่ หรือแนบสลิปจากปุ่มชำระเงิน')])
}

/** The owner's picture: บันทึก with the numbers read, or the finance form filled in; ไม่ใช่ keeps it as a picture. */
function ownerMessages(imageId: string, reading: ImageReading | null, deps: ChatImageDeps): LineMessage[] {
  const other = { type: 'postback' as const, label: 'ไม่ใช่รายการเงิน', data: imagePostbackData({ i: imageId, a: 'other' }), displayText: 'ไม่ใช่รายการเงิน' }
  const form = (params: Record<string, string>) => deps.financeUrl?.({ img: imageId, ...params }) ?? null
  if (reading && reading.type !== 'OTHER' && reading.amount !== null) {
    const kind = reading.direction ?? 'EXPENSE'
    const category = kind === 'EXPENSE' ? reading.category ?? 'GENERAL' : INCOME_CATEGORY
    const channel = reading.type === 'SLIP' ? 'TRANSFER' : 'CASH'
    const edit = form({ kind, amount: reading.amount.toFixed(2), cat: category, ch: channel })
    const body = `${kind === 'INCOME' ? 'รายรับ' : 'รายจ่าย'} ${baht(reading.amount)} บาท${reading.title ? `\n${reading.title}` : ''}${reading.date ? `\nวันที่ ${reading.date}` : ''}`
    return [
      {
        type: 'template',
        altText: `บันทึก${kind === 'INCOME' ? 'รายรับ' : 'รายจ่าย'} ${baht(reading.amount)} บาท`,
        template: {
          type: 'buttons',
          text: body.slice(0, 160),
          actions: [
            { type: 'postback', label: 'บันทึก', data: imagePostbackData({ i: imageId, a: 'fin', k: kind, m: reading.amount, c: category, ch: channel }), displayText: 'บันทึก' },
            ...(edit ? [{ type: 'uri' as const, label: 'แก้ไขก่อนบันทึก', uri: edit }] : []),
            other,
          ],
        },
      },
    ]
  }
  const income = form({ kind: 'INCOME' })
  const expense = form({ kind: 'EXPENSE' })
  if (!income || !expense) return [text('รูปนี้ยังบันทึกเป็นรายรับรายจ่ายจากแชทไม่ได้ (ยังไม่ได้ตั้งค่าฟอร์ม LINE)')]
  return [
    {
      type: 'template',
      altText: 'รูปนี้เป็นรายรับหรือรายจ่าย',
      template: {
        type: 'buttons',
        text: 'รูปนี้เป็นรายรับหรือรายจ่าย',
        actions: [{ type: 'uri', label: 'รายรับ', uri: income }, { type: 'uri', label: 'รายจ่าย', uri: expense }, other],
      },
    },
  ]
}

/** A picture came in the chat (already recorded once in line_messages). */
export async function handleChatImage(
  ev: { lineUserId: string; lineMessageId: string | null; imageSetLast?: boolean },
  deps: ChatImageDeps,
  send: Send,
): Promise<void> {
  const s = deps.store
  if (!ev.lineMessageId || !s.chatImageWho || !s.chatImageSave || !s.uploadSlip || !deps.provider.messageContent) return
  const who = await s.chatImageWho(ev.lineUserId, PAY_MARKER)
  if (who.role === 'NONE' || who.role === 'STAFF' || !who.contact_id) return
  const image = await deps.provider.messageContent(ev.lineMessageId)
  if (!image) return
  const path = `${who.contact_id}/${crypto.randomUUID()}.${EXT[image.contentType] ?? 'jpg'}`
  await s.uploadSlip(path, image.bytes, image.contentType)
  let reading: ImageReading | null = null
  try {
    reading = (await deps.readImage?.(image)) ?? null
  } catch {
    reading = null
  }

  // a friend not linked yet, or a picture that is plainly not a slip / bill: kept for the shop, said once per set
  const plainOther = reading?.type === 'OTHER' || (who.role === 'CUSTOMER' && reading?.type === 'RECEIPT')
  if (who.role === 'GENERAL' || (plainOther && who.role !== 'OWNER')) {
    const r = await s.chatImageSave({ lineUserId: ev.lineUserId, lineMessageId: ev.lineMessageId, path, kind: 'OTHER', reading })
    if (r.result !== 'OK' || r.duplicate) return void (await s.removeSlip?.(path).catch(() => undefined))
    if (ev.imageSetLast !== false) await send(() => [text(RECEIVED_OTHER)])
    return
  }
  if (who.role === 'OWNER' && reading?.type === 'OTHER') {
    const r = await s.chatImageSave({ lineUserId: ev.lineUserId, lineMessageId: ev.lineMessageId, path, kind: 'OTHER', reading })
    if (r.result !== 'OK' || r.duplicate) await s.removeSlip?.(path).catch(() => undefined)
    return
  }

  const saved = await s.chatImageSave({ lineUserId: ev.lineUserId, lineMessageId: ev.lineMessageId, path, kind: 'UNSORTED', reading })
  if (saved.result !== 'OK' || !saved.id || saved.duplicate) {
    await s.removeSlip?.(path).catch(() => undefined)
    return
  }
  const imageId = saved.id
  if (who.role === 'OWNER') return send(() => ownerMessages(imageId, reading, deps))

  // a customer: a slip when the reading says so, or right after ชำระเงิน; otherwise ask
  if (reading?.type !== 'SLIP' && !who.paying) {
    return send(() => [
      text(
        'รูปนี้คืออะไร',
        quick([
          { label: 'สลิปชำระเงิน', data: imagePostbackData({ i: imageId, a: 'slip' }) },
          { label: 'รูปอื่น', data: imagePostbackData({ i: imageId, a: 'other' }) },
        ]),
      ),
    ])
  }
  return slipFor(ev.lineUserId, imageId, who, reading?.amount ?? null, deps, send)
}

async function slipFor(lineUserId: string, imageId: string, who: ChatImageWho, amount: number | null, deps: ChatImageDeps, send: Send): Promise<void> {
  const bills = who.bills ?? []
  if (bills.length === 0) {
    await deps.store.chatImageSort?.({ lineUserId, imageId, as: 'OTHER', billId: null, amount: null, ownerMessages: null })
    return send(() => [text('ตอนนี้ไม่มีบิลที่ค้างชำระ ร้านได้รับรูปแล้ว')])
  }
  const bill = slipBill(who, amount)
  if (!bill) return send(() => [billQuestion(imageId, bills)])
  return recordSlip(lineUserId, imageId, bill, amount, who, deps, send)
}

/** A press on one of the picture buttons. */
export async function handleChatImagePostback(lineUserId: string, action: ImagePostback, deps: ChatImageDeps, send: Send): Promise<void> {
  const s = deps.store
  if (action.a === 'fin') {
    if (!s.chatImageFinance) return
    const r = await s.chatImageFinance(lineUserId, action.i, { kind: action.k, category: action.c, amount: Math.round(action.m * 100) / 100, channel: action.ch, note: null })
    if (r.result === 'OK') return send(() => [text(`บันทึกเข้าการเงินแล้ว ${r.doc_no ?? ''} · ${baht(Number(r.amount ?? action.m))} บาท`.replace('  ', ' '))])
    if (r.result === 'ALREADY') return send(() => [text(r.doc_no ? `รูปนี้บันทึกแล้ว ${r.doc_no}` : 'รูปนี้จัดการแล้ว')])
    if (r.result === 'NOT_OWNER') return
    return send(() => [text('บันทึกไม่สำเร็จ กรุณากด "แก้ไขก่อนบันทึก" แล้วตรวจหมวดและจำนวนเงิน')])
  }
  if (!s.chatImageSort) return
  if (action.a === 'other') {
    const r = await s.chatImageSort({ lineUserId, imageId: action.i, as: 'OTHER', billId: null, amount: null, ownerMessages: null })
    if (r.result === 'OK') return send(() => [text(RECEIVED_OTHER)])
    if (r.result === 'ALREADY') return send(() => [text('รูปนี้จัดการแล้ว')])
    return
  }
  if (!s.chatImageWho) return
  const who = await s.chatImageWho(lineUserId, PAY_MARKER)
  if (who.role !== 'CUSTOMER') return
  if (action.a !== 'bill') return slipFor(lineUserId, action.i, who, null, deps, send)
  const billId = action.b
  const bill = (who.bills ?? []).find((b) => b.id === billId)
  if (!bill) return send(() => [text(SLIP_FAIL.NOT_PAYABLE)])
  return recordSlip(lineUserId, action.i, bill, null, who, deps, send)
}
