/**
 * รับมัดจำ (owner 2026-12-03): what a receipt document prints. A receipt is issued only when money is taken:
 *  - ใบเสร็จรับเงินมัดจำ (DEPOSIT): the bill's goods with their quantity (no money per line), the money in ค่ามัดจำ.
 *  - ใบเสร็จรับเงิน (PAYMENT): a part payment of a bill written as one line, not every product.
 * The snapshot is saved with the document, so printing it again gives the same paper.
 */
import { DEPOSIT_RECEIPT_FORM_NAME, RECEIPT_FORM_NAME, type BillReceiptPrint } from '@/features/documents/utils/transaction-print'
import type { BillTemplateData } from '@/features/documents/utils/rental-bill-print'
import type { FullBill } from '@/lib/types/rental-return'

export type BillReceiptKind = 'DEPOSIT' | 'PAYMENT'

/** The document name = the shop form it is printed on. */
export const RECEIPT_KIND_FORM: Record<BillReceiptKind, string> = {
  DEPOSIT: DEPOSIT_RECEIPT_FORM_NAME,
  PAYMENT: RECEIPT_FORM_NAME,
}

export interface BillReceiptLine {
  name: string
  quantity: number
  unit: string
}

/** Saved with the document (bill_receipt_documents.snapshot). */
export interface BillReceiptSnapshot {
  customerName: string
  customerAddress?: string
  customerPhone?: string
  customerTaxId?: string
  siteName?: string
  /** อ้างอิง: the quotation / bill number; empty for a new bill (its number is known only once it is issued). */
  referenceNo?: string
  /** The bill's return day (YYYY-MM-DD): the กำหนดคืนสินค้า box of the ใบเสร็จรับเงิน form. */
  returnDate?: string
  /** DEPOSIT: the goods of the bill. PAYMENT: one line that says what was paid. */
  lines: BillReceiptLine[]
}

/** A saved receipt document as the app reads it. */
export interface BillReceiptDocument {
  id: string
  docNo: string
  kind: BillReceiptKind
  billId: string
  amount: number
  depositRaised: number
  tenders: Array<{ method: string; amount: number; reference?: string | null }>
  documentDate: string
  receivedOn: string
  signature?: string
  snapshot: BillReceiptSnapshot
  status: 'ACTIVE' | 'VOIDED'
  voidReason?: string
  createdAt: string
  /** The payment the document's money belongs to. */
  allocationId?: string
  /** ใบเสร็จรับเงินมัดจำ printed for money already received (owner 2026-12-24): it has no money of its own. */
  fromPayment: boolean
}

const baht = (n: number) => n.toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/** The paper of a receipt of a bill that exists: its customer and its goods (no money per line). */
export function billReceiptSnapshot(bill: FullBill, referenceNo?: string): BillReceiptSnapshot {
  return {
    customerName: bill.customerName,
    customerAddress: bill.customerAddress || undefined,
    customerPhone: bill.customerPhone || undefined,
    customerTaxId: bill.customerTaxId || undefined,
    siteName: bill.siteName || undefined,
    referenceNo: referenceNo || bill.billNo,
    returnDate: bill.scheduledReturnDate ? bill.scheduledReturnDate.slice(0, 10) : undefined,
    lines: bill.items.map((i) => ({ name: i.productName, quantity: Number(i.quantity) || 0, unit: i.unit || '' })),
  }
}

/** The bill's payments that put money into the deposit and are still live (each may get a ใบเสร็จรับเงินมัดจำ). */
export function depositPaymentsOf(bill: FullBill): NonNullable<FullBill['paymentAllocations']> {
  return (bill.paymentAllocations || []).filter((a) => !a.voided && a.deposit > 0)
}

/** The one line of a part payment: the bill it pays and what is left after it. */
export function paymentReceiptLine(billNo: string, owedBefore: number, amount: number): BillReceiptLine {
  const left = Math.max(0, Math.round((owedBefore - amount) * 100) / 100)
  // Short enough for the รายการ column of the shop form
  return { name: `รับชำระบิล ${billNo} ค้าง ${baht(owedBefore)} คงเหลือ ${baht(left)}`, quantity: 1, unit: 'รายการ' }
}

/** What the shop form prints for a receipt. */
export function receiptTemplateData(
  kind: BillReceiptKind,
  snapshot: BillReceiptSnapshot,
  docNo: string,
  documentDate: string,
  amount: number
): BillTemplateData {
  const base = {
    customerName: snapshot.customerName,
    customerAddress: snapshot.customerAddress,
    customerPhone: snapshot.customerPhone,
    customerTaxId: snapshot.customerTaxId,
    billNo: docNo,
    billDate: documentDate,
    headerReturnDate: snapshot.returnDate,
    siteName: snapshot.siteName,
    discount: 0,
    shippingFee: 0,
    taxAmount: 0,
    paidAmount: amount,
    outstandingAmount: 0,
  }
  if (kind === 'DEPOSIT') {
    return {
      ...base,
      // Goods only: price 0 prints "-" in ราคา / การเช่า / จำนวนเงิน; the money is in ค่ามัดจำ.
      items: snapshot.lines.map((l) => ({ name: l.name, quantity: l.quantity, unit: l.unit, price: 0, rentalType: 'NORMAL', lineTotal: 0 })),
      subtotal: 0,
      depositAmount: amount,
      grandTotal: 0,
    }
  }
  return {
    ...base,
    items: snapshot.lines.map((l) => ({
      name: l.name,
      quantity: l.quantity,
      unit: l.unit,
      price: amount,
      rentalType: 'SALE',
      rentalText: '-',
      lineTotal: amount,
    })),
    subtotal: amount,
    depositAmount: 0,
    grandTotal: amount,
  }
}

/** The print of a saved document; `billNo` stands in for อ้างอิง when the snapshot has none (a new bill). */
export function receiptPrintOf(doc: Pick<BillReceiptDocument, 'kind' | 'snapshot' | 'docNo' | 'documentDate' | 'amount' | 'signature'>, billNo: string): BillReceiptPrint {
  return {
    data: receiptTemplateData(doc.kind, doc.snapshot, doc.docNo, doc.documentDate, doc.amount),
    referenceNo: doc.snapshot.referenceNo || billNo,
    customerSignature: doc.signature,
  }
}
