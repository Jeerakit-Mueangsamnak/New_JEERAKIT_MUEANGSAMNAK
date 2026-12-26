import { describe, expect, it } from 'vitest'
import { assertValidMessages } from '@/lib/line/messages'
import { billImagesMessages, customerBillsMessages, menuData, parseMenuPostback, type MenuContext } from '@/lib/line/role-menu'

// ส่งบิลเป็นรูปภาพ (owner 2026-12-09): image messages, the customer's "ดูรูปบิล" button and its answer
const BILL = '11111111-2222-3333-4444-555555555555'
const URL1 = `https://x.supabase.co/storage/v1/object/sign/line-bill-images/bills/${BILL}/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee-1.jpg?token=abc.def`
const ctx: MenuContext = {
  shopName: 'ร้านทดสอบ',
  phone: null,
  payUrl: (id) => `https://liff.line.me/1-a/pay?bill=${id}`,
  jobUrl: () => null,
  appUrl: () => null,
}
const row = { id: BILL, bill_no: 'BL-1', status: 'ACTIVE', grand_total: 500, balance_due: 200, due_date: null, return_at: null }

describe('image messages', () => {
  it('accepts https pictures and refuses anything else', () => {
    expect(() => assertValidMessages([{ type: 'image', originalContentUrl: URL1, previewImageUrl: URL1 }])).not.toThrow()
    expect(() => assertValidMessages([{ type: 'image', originalContentUrl: 'http://x/a.jpg', previewImageUrl: URL1 }])).toThrow()
    expect(() => assertValidMessages([{ type: 'image', originalContentUrl: URL1 }])).toThrow()
    expect(() => assertValidMessages([{ type: 'image', originalContentUrl: `https://x/${'a'.repeat(2000)}`, previewImageUrl: URL1 }])).toThrow()
  })
})

describe('ดูรูปบิล', () => {
  it('the postback carries one bill id and nothing else', () => {
    expect(parseMenuPostback(menuData({ a: 'billimg', b: BILL }))).toEqual({ a: 'billimg', b: BILL })
    expect(parseMenuPostback('kind=menu&a=billimg')).toBeNull()
    expect(parseMenuPostback('kind=menu&a=billimg&b=not-a-uuid')).toBeNull()
  })

  it('the ดูบิล card shows the button only when the shop sent pictures', () => {
    const withImage = JSON.stringify(customerBillsMessages({ result: 'OK', owed: 200, rows: [{ ...row, image_at: '2026-12-09T01:00:00Z' }] }, false, ctx))
    expect(withImage).toContain('ดูรูปบิล')
    expect(withImage).toContain(`a=billimg&b=${BILL}`)
    expect(JSON.stringify(customerBillsMessages({ result: 'OK', owed: 200, rows: [{ ...row, image_at: null }] }, false, ctx))).not.toContain('ดูรูปบิล')
  })

  it('answers with the pictures, then when they were sent; never someone else’s', () => {
    const m = billImagesMessages({ result: 'OK', bill_no: 'BL-1', urls: [URL1, URL1], sent_at: '2026-12-09T01:00:00Z' }, ctx)
    expect(m.filter((x) => x.type === 'image')).toHaveLength(2)
    expect(m[m.length - 1].type).toBe('text')
    expect(() => assertValidMessages(m)).not.toThrow()
    expect(JSON.stringify(billImagesMessages({ result: 'NOT_ALLOWED' }, ctx))).not.toContain('image')
    expect(JSON.stringify(billImagesMessages({ result: 'NO_IMAGE' }, ctx))).not.toContain('"image"')
  })
})
