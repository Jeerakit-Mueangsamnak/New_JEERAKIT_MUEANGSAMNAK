import { describe, expect, it } from 'vitest'
import { paymentReceiptLine, receiptPrintOf, receiptTemplateData, RECEIPT_KIND_FORM } from '@/features/bills/services/bill-receipt'
import { placeCustomerSignature } from '@/features/documents/utils/documentRenderer'

const snapshot = {
  customerName: 'ลูกค้า ก',
  referenceNo: 'QT-23112569-001',
  lines: [{ name: 'นั่งร้าน 1.70', quantity: 40, unit: 'ชุด' }],
}

describe('รับมัดจำ receipt print data', () => {
  it('names the shop forms', () => {
    expect(RECEIPT_KIND_FORM).toEqual({ DEPOSIT: 'ใบเสร็จรับเงินมัดจำ', PAYMENT: 'ใบเสร็จรับเงิน' })
  })

  it('deposit receipt: goods with no money per line, the money in ค่ามัดจำ', () => {
    const d = receiptTemplateData('DEPOSIT', snapshot, 'RC-02122569-001', '2026-12-02', 6000)
    expect(d.billNo).toBe('RC-02122569-001')
    expect(d.items).toHaveLength(1)
    expect(d.items[0]).toMatchObject({ name: 'นั่งร้าน 1.70', quantity: 40, unit: 'ชุด', price: 0, lineTotal: 0 })
    expect(d.subtotal).toBe(0)
    expect(d.grandTotal).toBe(0)
    expect(d.depositAmount).toBe(6000)
    expect(d.paidAmount).toBe(6000)
  })

  it('part payment: one line that says the bill, owed before and left after', () => {
    const line = paymentReceiptLine('B-0001', 10000, 3000)
    expect(line.name).toBe('รับชำระบิล B-0001 ค้าง 10,000.00 คงเหลือ 7,000.00')
    const d = receiptTemplateData('PAYMENT', { customerName: 'ก', lines: [line] }, 'RCP-1', '2026-12-03', 3000)
    expect(d.items[0]).toMatchObject({ price: 3000, lineTotal: 3000, quantity: 1, rentalText: '-' })
    expect(d.grandTotal).toBe(3000)
    expect(d.depositAmount).toBe(0)
  })

  it('never prints a negative balance left', () => {
    expect(paymentReceiptLine('B-1', 100, 150).name).toContain('คงเหลือ 0.00')
  })

  it('reprint: the bill number stands in when the snapshot has no reference', () => {
    const doc = { kind: 'DEPOSIT' as const, snapshot: { ...snapshot, referenceNo: undefined }, docNo: 'RC-1', documentDate: '2026-12-01', amount: 500, signature: undefined }
    expect(receiptPrintOf(doc, 'B-0009').referenceNo).toBe('B-0009')
    expect(receiptPrintOf({ ...doc, snapshot }, 'B-0009').referenceNo).toBe('QT-23112569-001')
  })
})

describe('placeCustomerSignature', () => {
  const html =
    '<div>ผู้รับเงิน<div style="display:flex; position:relative"></div></div>' +
    '<div><span>ผู้จ่ายเงิน</span><div style="height:40px; display:flex; position:relative"></div></div>'
  const png = 'data:image/png;base64,iVBORw0KGgo='

  it('puts the signature in the box after ผู้จ่ายเงิน only', () => {
    const out = placeCustomerSignature(html, png)
    const at = out.indexOf('<img')
    expect(at).toBeGreaterThan(out.indexOf('ผู้จ่ายเงิน'))
    expect(out.match(/<img/g)).toHaveLength(1)
  })

  it('ignores anything that is not a PNG data URL', () => {
    expect(placeCustomerSignature(html, 'javascript:alert(1)')).toBe(html)
    expect(placeCustomerSignature(html, 'data:image/png;base64,"><script>')).toBe(html)
  })

  it('leaves a form with no payer box as it is', () => {
    expect(placeCustomerSignature('<div>ใบเสร็จ</div>', png)).toBe('<div>ใบเสร็จ</div>')
  })
})
