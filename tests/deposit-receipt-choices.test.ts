// ใบเสร็จรับเงินมัดจำ of money already received (owner 2026-12-24): one print choice per payment that put money into
// the deposit; it is numbered by the server only when printed, and no money is taken.
import { describe, expect, it, vi } from 'vitest'

const issued = vi.hoisted(() => ({ fn: vi.fn() }))
vi.mock('@/features/bills/services/bill-service', () => ({ issueDepositReceiptFromPayment: issued.fn }))
vi.mock('@/features/bills/api/bill-repository', () => ({ fetchQuotationNo: vi.fn(async () => 'QT-9') }))
vi.mock('@/features/documents/utils/transaction-print', () => ({
  DEPOSIT_RECEIPT_FORM_NAME: 'ใบเสร็จรับเงินมัดจำ',
  RECEIPT_FORM_NAME: 'ใบเสร็จรับเงิน',
  pickBillFormTemplate: (templates: Array<{ name: string }>, name: string) => templates.find((t) => t.name === name),
  renderBillReceiptPagesHtml: (print: { data: { billNo: string; depositAmount: number }; referenceNo: string }) => [
    `${print.data.billNo}|${print.data.depositAmount}|${print.referenceNo}`,
  ],
  thaiDocDate: (d: string) => d,
}))

import { depositReceiptChoices } from '@/features/bills/utils/deposit-receipt-choices'
import type { FullBill } from '@/lib/types/rental-return'
import type { DocumentTemplate } from '@/lib/types/document'

const form = { name: 'ใบเสร็จรับเงินมัดจำ' } as DocumentTemplate
const allocation = (id: string, deposit: number, voided = false) => ({
  id, total: deposit, sale: 0, shipping: 0, deposit, rental: 0, other: 0, outstandingAfter: 0, tenders: [],
  receivedOn: '2026-12-24', createdAt: '2026-12-24T10:00:00Z', voided,
})
const bill = (allocations: ReturnType<typeof allocation>[], extra: Partial<FullBill> = {}) =>
  ({
    id: 'b1', billNo: 'BL-1', customerName: 'ลูกค้า', serverStatus: 'ACTIVE', quotationId: 'q1', scheduledReturnDate: '2026-12-30',
    items: [{ productName: 'นั่งร้าน', quantity: 10, unit: 'ชุด' }],
    paymentAllocations: allocations,
    ...extra,
  }) as unknown as FullBill

describe('depositReceiptChoices', () => {
  it('no deposit received, no form, or a dead bill: no choice', () => {
    expect(depositReceiptChoices(bill([allocation('a1', 0)]), [form], {})).toEqual([])
    expect(depositReceiptChoices(bill([allocation('a1', 500, true)]), [form], {})).toEqual([])
    expect(depositReceiptChoices(bill([allocation('a1', 500)]), [], {})).toEqual([])
    expect(depositReceiptChoices(bill([allocation('a1', 500)], { serverStatus: 'VOID' }), [form], {})).toEqual([])
    expect(depositReceiptChoices(null, [form], {})).toEqual([])
  })

  it('one payment: the form name; the document is issued for that payment only when printed', async () => {
    issued.fn.mockResolvedValueOnce({
      id: 'd1', docNo: 'RC-0001', kind: 'DEPOSIT', billId: 'b1', amount: 2000, depositRaised: 0, tenders: [],
      documentDate: '2026-12-24', receivedOn: '2026-12-24', snapshot: { customerName: 'ลูกค้า', referenceNo: 'QT-9', lines: [] },
      status: 'ACTIVE', createdAt: '', fromPayment: true,
    })
    const [choice, ...rest] = depositReceiptChoices(bill([allocation('a1', 2000)]), [form], {})
    expect(rest).toEqual([])
    expect(choice.name).toBe('ใบเสร็จรับเงินมัดจำ')
    expect(issued.fn).not.toHaveBeenCalled()
    expect(await choice.prepare!()).toEqual(['RC-0001|2000|QT-9'])
    expect(issued.fn).toHaveBeenCalledWith('a1', expect.objectContaining({ referenceNo: 'QT-9', lines: [{ name: 'นั่งร้าน', quantity: 10, unit: 'ชุด' }] }))
  })

  it('several payments into the deposit: one choice each, named by its money', () => {
    const choices = depositReceiptChoices(bill([allocation('a1', 1000), allocation('a2', 0), allocation('a3', 500)]), [form], {})
    expect(choices.map((c) => c.name)).toEqual(['ใบเสร็จรับเงินมัดจำ 1,000.00 บาท (2026-12-24)', 'ใบเสร็จรับเงินมัดจำ 500.00 บาท (2026-12-24)'])
  })
})
