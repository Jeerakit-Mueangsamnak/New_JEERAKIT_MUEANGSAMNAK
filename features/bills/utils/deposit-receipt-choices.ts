/**
 * ใบเสร็จรับเงินมัดจำ in the print window of a bill (owner 2026-12-24): one choice per payment that put money
 * into the deposit. Ticking it and printing gives that money its own numbered document (issued then, once;
 * printing again gives the same number). No money is taken.
 */
import type { PrintFormChoice } from '@/components/common/PostSavePrintModal'
import type { BusinessSettings } from '@/features/settings/types/settings-page.types'
import type { DocumentTemplate } from '@/lib/types/document'
import type { FullBill } from '@/lib/types/rental-return'
import { dbErrorMessage } from '@/lib/db/rpc'
import { DEPOSIT_RECEIPT_FORM_NAME, pickBillFormTemplate, renderBillReceiptPagesHtml, thaiDocDate } from '@/features/documents/utils/transaction-print'
import { fetchQuotationNo } from '@/features/bills/api/bill-repository'
import { billReceiptSnapshot, depositPaymentsOf, receiptPrintOf } from '@/features/bills/services/bill-receipt'
import { issueDepositReceiptFromPayment } from '@/features/bills/services/bill-service'
import { formatBaht } from '@/features/bills/utils/bill-workspace'

export function depositReceiptChoices(
  bill: FullBill | null | undefined,
  templates: DocumentTemplate[],
  business: Partial<BusinessSettings>
): PrintFormChoice[] {
  if (!bill || ['VOID', 'CANCELLED'].includes(bill.serverStatus || '')) return []
  const form = pickBillFormTemplate(templates, DEPOSIT_RECEIPT_FORM_NAME)
  const payments = depositPaymentsOf(bill)
  if (!form || payments.length === 0) return []
  return payments.map((a) => ({
    // One payment: the form's own name; several: which money each one is for.
    name: payments.length === 1 ? DEPOSIT_RECEIPT_FORM_NAME : `${DEPOSIT_RECEIPT_FORM_NAME} ${formatBaht(a.deposit)} บาท (${thaiDocDate(a.receivedOn)})`,
    pages: [],
    prepare: async () => {
      const referenceNo = bill.quotationNo || (bill.quotationId ? await fetchQuotationNo(bill.quotationId).catch(() => null) : null) || undefined
      try {
        const doc = await issueDepositReceiptFromPayment(a.id, billReceiptSnapshot(bill, referenceNo))
        return renderBillReceiptPagesHtml(receiptPrintOf(doc, bill.billNo), business, form)
      } catch (err: unknown) {
        throw new Error(dbErrorMessage(err instanceof Error ? err.message : '') || 'ออกใบเสร็จรับเงินมัดจำไม่สำเร็จ')
      }
    },
  }))
}
