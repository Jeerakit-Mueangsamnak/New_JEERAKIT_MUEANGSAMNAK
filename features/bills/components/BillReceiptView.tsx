'use client'

/**
 * รับมัดจำ (owner 2026-12-03), opened from จัดการบิล:
 *  - a bill picked in the list: its goods and customer are used; the document may be ใบเสร็จรับเงินมัดจำ, or
 *    ใบเสร็จรับเงิน for a part payment of what the bill still owes (one line, not every product).
 *  - no bill picked: a new bill is made here (customer, goods, dates) and its deposit is taken in the same step.
 * วันที่เอกสาร / วันที่รับเงิน start at today and may be set back. The receipt is issued only once the money is
 * taken (เงินสด / QR Code, as on the POS payment page), then the shop form is printed.
 */
import React, { useEffect, useMemo, useState } from 'react'
import { HandCoins, PenLine, Trash2, FileCheck, UserPlus } from 'lucide-react'
import { COMMAND_BUTTON_SIZE_CLASSES, BUTTON_FUNCTION_COLOURS, StepNavButton } from '@/components/common/ActionButton'
import { useNotice } from '@/components/common/ConfirmDialogProvider'
import { CustomDatePicker, getLocalDateString, parseLocalDate } from '@/components/common/CustomDatePicker'
import { CustomSelect, type SelectOption } from '@/components/common/CustomSelect'
import { DataTableFrame, DATA_TABLE_CLASSES, DATA_TABLE_THEAD_CLASSES } from '@/components/common/DataTableFrame'
import { NumericInput } from '@/components/common/NumericInput'
import { PostSavePrintModal, type PrintFormChoice } from '@/components/common/PostSavePrintModal'
import { SignaturePad } from '@/components/common/SignaturePad'
import { useToast } from '@/components/common/Toast'
import { useSystemSettings } from '@/lib/contexts/SystemSettingsContext'
import type { FullBill } from '@/lib/types/rental-return'
import type { Customer } from '@/lib/types/rental-pos'
import { isPinCancelled } from '@/lib/db/pin-confirm'
import { dbErrorMessage } from '@/lib/db/rpc'
import { loadProducts } from '@/features/products/services/product-storage'
import { loadCategories } from '@/lib/category-rules-storage'
import { isNoChargeRental } from '@/features/pos/services/accessory-rules'
import { CartDatesButton, CartDatesModal } from '@/features/pos/components/CartDetailFields'
import { CustomerUnifiedSelector } from '@/features/pos/components/CustomerUnifiedSelector'
import { PaymentMethodSelector, type PaymentMethodType } from '@/features/pos/components/payment/PaymentMethodSelector'
import { PaymentDynamicContent } from '@/features/pos/components/payment/PaymentDynamicContent'
import { QrPaymentDialog } from '@/features/pos/components/payment/QrPaymentDialog'
import { useSplitPayment } from '@/features/pos/hooks/useSplitPayment'
import { NewCustomerModal } from '@/features/customers/components/NewCustomerModal'
import { useCreateCustomer } from '@/features/customers/hooks/useCreateCustomer'
import { composeAddress } from '@/features/customers/api/customer-repository'
import { isIdCardUploadError, loadCustomers, syncCustomersFromSupabase } from '@/features/customers/services/customer-storage'
import { getSharedTemplates } from '@/features/documents/services/template-library-storage'
import { pickBillFormTemplate, renderBillReceiptPagesHtml } from '@/features/documents/utils/transaction-print'
import { fetchQuotationNo } from '@/features/bills/api/bill-repository'
import { issueBillReceipt, type BillLineInput } from '@/features/bills/services/bill-service'
import {
  RECEIPT_KIND_FORM,
  paymentReceiptLine,
  receiptPrintOf,
  type BillReceiptKind,
  type BillReceiptLine,
  type BillReceiptSnapshot,
} from '@/features/bills/services/bill-receipt'
import { formatBaht } from '@/features/bills/utils/bill-workspace'

interface BillReceiptViewProps {
  /** The bill picked in the list; null = a new bill is made here. */
  bill: FullBill | null
  onClose: () => void
  /** The receipt was issued (and its print window closed). */
  onSaved: () => void | Promise<void>
}

interface NewLine {
  key: string
  productId: string
  name: string
  unit: string
  rentalType: 'NORMAL' | 'DAILY' | 'SALE'
  quantity: number
  unitPrice: number
  rounds: number
  isNoCharge: boolean
}

const round2 = (n: number) => Math.round(n * 100) / 100
const today = () => getLocalDateString(new Date())
const daysOf = (start: string, end: string) => {
  const a = new Date(`${start}T00:00:00`).getTime()
  const b = new Date(`${end}T00:00:00`).getTime()
  return Number.isNaN(a) || Number.isNaN(b) ? 1 : Math.max(1, Math.round((b - a) / 86400000) + 1)
}

const cell = 'px-1 text-center'
const numberBox =
  'w-full min-w-0 h-7 px-0.5 text-center font-bold border rounded-lg text-[11px] focus:outline-none border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-900 focus:ring-2 focus:ring-emerald-500'
const fieldLabel = 'text-[10px] sm:text-[11px] font-bold text-slate-700 dark:text-slate-300 block truncate'
const amountBox =
  'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2 py-1.5 text-sm font-mono font-black text-right focus:outline-none focus:ring-2 focus:ring-emerald-500 min-w-0'

const KIND_OPTIONS: Record<BillReceiptKind, SelectOption> = {
  DEPOSIT: { value: 'DEPOSIT', label: RECEIPT_KIND_FORM.DEPOSIT },
  PAYMENT: { value: 'PAYMENT', label: RECEIPT_KIND_FORM.PAYMENT },
}

export function BillReceiptView({ bill, onClose, onSaved }: BillReceiptViewProps) {
  const { showToast } = useToast()
  const notice = useNotice()
  const { settings: systemSettings } = useSystemSettings()
  const business = systemSettings.business || {}
  const isNew = !bill
  const owed = round2(Math.max(0, Number(bill?.outstandingAmount || 0)))

  const [step, setStep] = useState<1 | 2>(1)
  const [kind, setKind] = useState<BillReceiptKind>('DEPOSIT')
  const [documentDate, setDocumentDate] = useState(today)
  const [receivedOn, setReceivedOn] = useState(today)
  const [signature, setSignature] = useState<string | null>(null)
  const [signing, setSigning] = useState(false)
  const [amount, setAmount] = useState<number>(() => round2(Math.max(0, Number(bill?.depositOutstanding || 0))))
  const [referenceNo, setReferenceNo] = useState(bill?.quotationNo || '')
  const [isSaving, setIsSaving] = useState(false)
  const [printing, setPrinting] = useState<{ title: string; forms: PrintFormChoice[]; docNo: string } | null>(null)

  // A picked bill: the quotation it came from is the reference, else the bill itself.
  useEffect(() => {
    if (!bill || bill.quotationNo || !bill.quotationId) return
    let alive = true
    fetchQuotationNo(bill.quotationId)
      .then((no) => alive && no && setReferenceNo(no))
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [bill])

  const pickKind = (k: BillReceiptKind) => {
    setKind(k)
    setAmount(k === 'PAYMENT' ? owed : round2(Math.max(0, Number(bill?.depositOutstanding || 0))))
  }

  // ─── a new bill (no bill picked) ──────────────────────────────────────────
  const [customer, setCustomer] = useState<Customer | null>(null)
  const [customers, setCustomers] = useState<Customer[]>(() => (isNew ? loadCustomers() : []))
  const [showAddCustomer, setShowAddCustomer] = useState(false)
  const createCustomer = useCreateCustomer()
  const [lines, setLines] = useState<NewLine[]>([])
  const [categoryId, setCategoryId] = useState('')
  const [rentalDate, setRentalDate] = useState(today)
  const [returnDate, setReturnDate] = useState(today)
  const [showDates, setShowDates] = useState(false)

  useEffect(() => {
    if (!isNew) return
    let alive = true
    void syncCustomersFromSupabase()
      .then((list) => alive && setCustomers(list))
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [isNew])

  const products = useMemo(() => (isNew ? loadProducts() : []), [isNew])
  const categories = useMemo(() => (isNew ? loadCategories().filter((c) => c.isActive !== false) : []), [isNew])
  const categoryOptions: SelectOption[] = useMemo(
    () => [{ value: '', label: 'ทุกหมวดหมู่' }, ...categories.map((c) => ({ value: c.id, label: c.name }))],
    [categories]
  )
  const productOptions: SelectOption[] = useMemo(() => {
    const cat = categories.find((c) => c.id === categoryId)
    return products
      .filter((p) => p.status !== 'INACTIVE')
      .filter((p) => !cat || p.categoryId === cat.id || p.category === cat.name)
      .map((p) => ({ value: p.id, label: p.name }))
  }, [products, categories, categoryId])

  const addProduct = (id: string) => {
    const p = products.find((x) => x.id === id)
    if (!p) return
    const rentalType = p.rentalType
    const noCharge = rentalType !== 'SALE' && isNoChargeRental(p)
    setLines((prev) => [
      ...prev,
      {
        key: `${p.id}-${Date.now()}`,
        productId: p.id,
        name: p.name,
        unit: p.unit || 'ชิ้น',
        rentalType,
        quantity: 1,
        unitPrice: noCharge ? 0 : rentalType === 'DAILY' ? p.dailyPrice : rentalType === 'SALE' ? p.salePrice ?? 0 : p.normalPrice,
        rounds: 1,
        isNoCharge: noCharge,
      },
    ])
  }
  const updateLine = (key: string, patch: Partial<NewLine>) => setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)))
  const linePeriods = (l: NewLine) => (l.rentalType === 'SALE' ? 1 : l.rentalType === 'DAILY' ? daysOf(rentalDate, returnDate) : Math.max(1, l.rounds))
  const goodsTotal = round2(lines.reduce((s, l) => s + (l.isNoCharge ? 0 : l.quantity * l.unitPrice * linePeriods(l)), 0))

  const pickCustomer = (picked: Customer | null) => {
    if (picked?.isSuspended) {
      showToast('ลูกค้าถูกระงับสิทธิ์', `ลูกค้า ${picked.customerName} ถูกระงับสิทธิ์ ไม่สามารถทำรายการได้`, 'ERROR')
      return
    }
    setCustomer(picked)
  }

  const handleAddCustomer = async (newCustomer: Customer): Promise<boolean> => {
    try {
      const saved = await createCustomer(newCustomer)
      setCustomers(loadCustomers())
      setCustomer(saved)
      showToast('เพิ่มลูกค้าสำเร็จ', `เพิ่มลูกค้า ${newCustomer.customerName} เรียบร้อยแล้ว`, 'SUCCESS')
      return true
    } catch (err: unknown) {
      if (isIdCardUploadError(err)) {
        setCustomers(loadCustomers())
        setCustomer(err.saved)
        showToast('บันทึกข้อมูลลูกค้าแล้ว', err.message, 'INFO')
        return true
      }
      const failure = err as { tag?: string; message?: string } | null
      if (failure?.tag === 'DUPLICATE_CUSTOMER') return false
      showToast('ไม่สามารถเพิ่มลูกค้าได้', failure?.message || 'เกิดข้อผิดพลาด', 'ERROR')
      return false
    }
  }

  // ─── what the paper shows ─────────────────────────────────────────────────
  const goodsLines: BillReceiptLine[] = isNew
    ? lines.map((l) => ({ name: l.name, quantity: l.quantity, unit: l.unit }))
    : (bill?.items || []).map((i) => ({ name: i.productName, quantity: Number(i.quantity) || 0, unit: i.unit || '' }))

  const snapshot = (): BillReceiptSnapshot => {
    const base = isNew
      ? {
          customerName: customer?.customerName || '',
          customerAddress: customer ? composeAddress(customer) || undefined : undefined,
          customerPhone: customer?.phone || undefined,
          customerTaxId: customer?.taxId || undefined,
          returnDate: lines.some((l) => l.rentalType !== 'SALE') ? returnDate : undefined,
        }
      : {
          customerName: bill!.customerName,
          customerAddress: bill!.customerAddress || undefined,
          customerPhone: bill!.customerPhone || undefined,
          customerTaxId: bill!.customerTaxId || undefined,
          siteName: bill!.siteName || undefined,
          referenceNo: referenceNo || bill!.billNo,
          returnDate: bill!.scheduledReturnDate ? bill!.scheduledReturnDate.slice(0, 10) : undefined,
        }
    return {
      ...base,
      lines: kind === 'PAYMENT' && bill ? [paymentReceiptLine(bill.billNo, owed, amount)] : goodsLines,
    }
  }

  // ─── step 1 → 2 ───────────────────────────────────────────────────────────
  const toPayment = () => {
    const now = today()
    if (!documentDate || documentDate > now) return showToast('วันที่เอกสารไม่ถูกต้อง', 'วันที่เอกสารต้องไม่อยู่ในอนาคต', 'ERROR')
    if (!receivedOn || receivedOn > now) return showToast('วันที่รับเงินไม่ถูกต้อง', 'วันที่รับเงินต้องไม่อยู่ในอนาคต', 'ERROR')
    if (isNew) {
      if (!customer || !customer.customerName.trim()) return showToast('กรุณาเลือกลูกค้า', 'เลือกลูกค้าในระบบ หรือพิมพ์ชื่อลูกค้าทั่วไป', 'ERROR')
      if (lines.length === 0) return showToast('ยังไม่มีรายการสินค้า', 'เลือกสินค้าอย่างน้อย 1 รายการ', 'ERROR')
      if (lines.some((l) => l.rentalType !== 'SALE') && returnDate < rentalDate) {
        return showToast('ช่วงวันเช่าไม่ถูกต้อง', 'วันกำหนดคืนต้องไม่ก่อนวันเริ่มเช่า', 'ERROR')
      }
    }
    if (!(amount > 0)) return showToast('กรุณาใส่ยอดเงิน', kind === 'PAYMENT' ? 'ใส่ยอดที่ลูกค้าชำระงวดนี้' : 'ใส่ยอดเงินมัดจำที่รับ', 'ERROR')
    if (kind === 'PAYMENT' && amount > owed + 0.004) return showToast('ยอดเกินยอดค้างชำระ', `บิลนี้ค้างชำระ ${formatBaht(owed)} บาท`, 'ERROR')
    setStep(2)
  }

  // ─── step 2: the money (as on the POS payment page) ───────────────────────
  const [method, setMethod] = useState<PaymentMethodType | null>(null)
  const [cashInput, setCashInput] = useState('')
  const [bankRef, setBankRef] = useState('')
  const pay = useSplitPayment({ due: step === 2 ? amount : 0, method: step === 2 ? method : null, setMethod, cashInput, setCashInput })
  const promptPayId = business.promptPayValue || ''

  const newBillLines = (): BillLineInput[] =>
    lines.map((l) => {
      const base: BillLineInput = {
        productId: l.productId,
        mode: l.rentalType === 'SALE' ? 'SALE' : 'RENTAL',
        quantity: l.quantity,
        unitPrice: l.isNoCharge ? undefined : l.unitPrice,
      }
      if (l.rentalType === 'SALE') return base
      return {
        ...base,
        calc: l.rentalType === 'DAILY' ? 'PER_DAY' : 'PER_PERIOD',
        periods: linePeriods(l),
        startAt: new Date(`${rentalDate}T00:00:00`).toISOString(),
        endAt: new Date(`${returnDate}T23:59:59`).toISOString(),
      }
    })

  const issue = async () => {
    if (isSaving) return
    if (!method) return showToast('ยังไม่ได้เลือกช่องทางรับเงิน', 'เลือก เงินสด หรือ QR Code', 'ERROR')
    if (pay.blocker) {
      await notice(pay.blocker)
      return
    }
    if (pay.totals.collected + 0.004 < amount) {
      return showToast('รับเงินยังไม่ครบ', `ต้องรับ ${formatBaht(amount)} บาท รับแล้ว ${formatBaht(pay.totals.collected)} บาท`, 'ERROR')
    }
    setIsSaving(true)
    try {
      const snap = snapshot()
      const result = await issueBillReceipt({
        billId: bill?.id ?? null,
        newBill: isNew
          ? {
              customerId: customer?.id || null,
              guestName: customer?.id ? null : customer?.customerName,
              documentDate,
              lines: newBillLines(),
            }
          : undefined,
        kind,
        tenders: pay.totals.tenders.map((t) => ({ ...t, reference: t.method === 'CASH' ? undefined : bankRef || undefined })),
        documentDate,
        receivedOn,
        signature,
        snapshot: snap,
      })
      const doc = { ...result.document, signature: signature || undefined }
      const billNo = result.bill?.billNo || bill?.billNo || ''
      showToast('ออกใบเสร็จสำเร็จ', `${RECEIPT_KIND_FORM[kind]} ${doc.docNo} ยอด ${formatBaht(doc.amount)} บาท`, 'SUCCESS')
      // The receipt on its shop form; no form of that name = saved, nothing to print.
      const formName = RECEIPT_KIND_FORM[kind]
      try {
        const template = pickBillFormTemplate(await getSharedTemplates(), formName)
        if (!template) {
          showToast('ยังไม่มีแบบฟอร์ม', `ร้านยังไม่มีแบบฟอร์มชื่อ "${formName}" ในเอกสารบิล`, 'ERROR')
          await onSaved()
          return
        }
        setPrinting({
          title: `ออก${formName}แล้ว`,
          docNo: doc.docNo,
          forms: [{ name: formName, pages: renderBillReceiptPagesHtml(receiptPrintOf(doc, billNo), business, template) }],
        })
      } catch (err: unknown) {
        showToast('พิมพ์ใบเสร็จไม่ได้', err instanceof Error ? err.message : 'โหลดแบบฟอร์มไม่สำเร็จ', 'ERROR')
        await onSaved()
      }
    } catch (err: any) {
      if (isPinCancelled(err)) return
      showToast('ออกใบเสร็จไม่สำเร็จ', dbErrorMessage(err?.message || '') || 'กรุณาลองใหม่', 'ERROR')
    } finally {
      setIsSaving(false)
    }
  }

  const kindOptions: SelectOption[] = isNew || owed <= 0 ? [KIND_OPTIONS.DEPOSIT] : [KIND_OPTIONS.DEPOSIT, KIND_OPTIONS.PAYMENT]

  return (
    <div className="flex flex-col min-h-0 h-full w-full overflow-hidden animate-in fade-in duration-150 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 shadow-sm text-slate-900 dark:text-slate-100">
      {/* 1. Title */}
      <div className="border-b border-slate-200 dark:border-slate-700 px-3 py-2 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <div className="p-2 rounded-xl text-white shrink-0 bg-emerald-700">
            <HandCoins className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <h2 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-slate-100 truncate flex items-center gap-2">
              <span>รับมัดจำ</span>
              {bill && <span className="font-mono text-blue-600 dark:text-blue-400 font-black">{bill.billNo}</span>}
            </h2>
            {bill && (
              <p className="text-[11px] text-slate-600 dark:text-slate-400 truncate">
                ลูกค้า: <strong className="text-slate-800 dark:text-slate-200">{bill.customerName}</strong> {bill.customerPhone ? `(${bill.customerPhone})` : ''}
              </p>
            )}
          </div>
        </div>
      </div>

      {/* 2. Document: name, dates, signature */}
      <div className="p-2 border-b border-slate-200 dark:border-slate-700 shrink-0 grid grid-cols-2 lg:grid-cols-4 gap-1.5 sm:gap-2 items-end">
        <div className="space-y-1 min-w-0">
          <label className={fieldLabel}>ชื่อเอกสาร</label>
          <CustomSelect value={kind} onChange={(v) => pickKind(v as BillReceiptKind)} options={kindOptions} disabled={step === 2} />
        </div>
        <div className="space-y-1 min-w-0">
          <label className={fieldLabel}>วันที่เอกสาร</label>
          <CustomDatePicker
            value={parseLocalDate(documentDate)}
            onChange={(d) => setDocumentDate(d ? getLocalDateString(d) : today())}
            showClear={false}
            disabled={step === 2}
          />
        </div>
        <div className="space-y-1 min-w-0">
          <label className={fieldLabel}>วันที่รับเงิน</label>
          <CustomDatePicker
            value={parseLocalDate(receivedOn)}
            onChange={(d) => setReceivedOn(d ? getLocalDateString(d) : today())}
            showClear={false}
            disabled={step === 2}
          />
        </div>
        <div className="space-y-1 min-w-0">
          <label className={fieldLabel}>ลายเซ็นลูกค้า</label>
          <button
            type="button"
            onClick={() => setSigning(true)}
            className={`${COMMAND_BUTTON_SIZE_CLASSES} h-9 w-full inline-flex items-center justify-center border ${signature ? 'bg-white dark:bg-slate-900 border-emerald-600 text-emerald-800 dark:text-emerald-300' : BUTTON_FUNCTION_COLOURS.edit}`}
          >
            {signature ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={signature} alt="ลายเซ็นลูกค้า" className="h-7 max-w-[120px] object-contain dark:invert" />
            ) : (
              <>
                <PenLine />
                <span>เพิ่มลายเซ็นลูกค้า</span>
              </>
            )}
          </button>
        </div>
      </div>

      {step === 1 ? (
        <>
          {/* 3. Goods: a new bill picks its products; a picked bill shows its own */}
          {isNew && (
            <div className="p-2 border-b border-slate-200 dark:border-slate-700 shrink-0 grid grid-cols-2 gap-1.5 sm:gap-2">
              <div className="space-y-1 min-w-0">
                <label className={fieldLabel}>หมวดหมู่สินค้า</label>
                <CustomSelect value={categoryId} onChange={(v) => setCategoryId(String(v))} options={categoryOptions} placeholder="ทุกหมวดหมู่" />
              </div>
              <div className="space-y-1 min-w-0">
                <label className={fieldLabel}>สินค้า</label>
                <CustomSelect
                  value=""
                  onChange={(v) => addProduct(String(v))}
                  options={productOptions}
                  placeholder="เลือกสินค้า..."
                  emptyText="ไม่มีสินค้าในหมวดนี้"
                  searchable
                />
              </div>
            </div>
          )}

          {kind === 'PAYMENT' && bill ? (
            <DataTableFrame fill rowCount={1} className="flex-1 min-h-0 min-w-0 rounded-none bg-transparent">
              <table className={`${DATA_TABLE_CLASSES} text-[11px] leading-tight`}>
                <colgroup>
                  <col className="w-[44px]" />
                  <col className="w-auto" />
                  <col className="w-[120px]" />
                </colgroup>
                <thead className={`${DATA_TABLE_THEAD_CLASSES} border-b border-slate-200 dark:border-slate-700 shadow-sm text-xs`}>
                  <tr>
                    <th className="px-1 text-center">ลำดับ</th>
                    <th className="px-1 text-left">รายการ</th>
                    <th className="px-1 text-right">จำนวนเงิน</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td className={`${cell} font-bold`}>1</td>
                    <td className="px-1 font-bold">{paymentReceiptLine(bill.billNo, owed, amount).name}</td>
                    <td className="px-1 text-right font-mono font-bold">{formatBaht(amount)}</td>
                  </tr>
                </tbody>
              </table>
            </DataTableFrame>
          ) : (
            <DataTableFrame fill rowCount={isNew ? lines.length : goodsLines.length} className="flex-1 min-h-0 min-w-0 rounded-none bg-transparent">
              <table className={`${DATA_TABLE_CLASSES} text-[10px] leading-tight`}>
                <colgroup>
                  <col className="w-[44px]" />
                  <col className="w-auto" />
                  <col className="w-[64px]" />
                  <col className="w-[60px]" />
                  {isNew && <col className="w-[80px]" />}
                  {isNew && <col className="w-[52px]" />}
                  {isNew && <col className="w-[90px]" />}
                  {isNew && <col className="w-[44px]" />}
                </colgroup>
                <thead className={`${DATA_TABLE_THEAD_CLASSES} border-b border-slate-200 dark:border-slate-700 shadow-sm text-xs`}>
                  <tr>
                    <th className="px-1 text-center">ลำดับ</th>
                    <th className="px-1 text-left">รายการสินค้า</th>
                    <th className="px-1 text-center">จำนวน</th>
                    <th className="px-1 text-center">หน่วย</th>
                    {isNew && <th className="px-1 text-center">ราคา/หน่วย</th>}
                    {isNew && <th className="px-1 text-center">รอบ</th>}
                    {isNew && <th className="px-1 text-right">จำนวนเงิน</th>}
                    {isNew && <th className="px-1 text-center">จัดการ</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-700/60">
                  {isNew
                    ? lines.map((l, index) => (
                        <tr key={l.key} className="hover:bg-slate-50/80 dark:hover:bg-slate-700/30">
                          <td className={`${cell} font-bold text-slate-600 dark:text-slate-400`}>{index + 1}</td>
                          <td className="px-1 font-bold text-slate-800 dark:text-slate-200 overflow-hidden">
                            <div className="truncate">{l.name}</div>
                            <div className="text-[10px] text-slate-600 dark:text-slate-400">
                              {l.rentalType === 'DAILY' ? 'รายวัน' : l.rentalType === 'SALE' ? 'ขายขาด' : 'ตามรอบ'}
                            </div>
                          </td>
                          <td className={cell}>
                            <NumericInput
                              min={1}
                              allowDecimals={false}
                              value={l.quantity}
                              defaultValueOnBlur={1}
                              onChange={(v) => v !== '' && updateLine(l.key, { quantity: Math.max(1, Number(v)) })}
                              className={numberBox}
                            />
                          </td>
                          <td className={`${cell} text-slate-700 dark:text-slate-300`}>{l.unit}</td>
                          <td className={cell}>
                            {l.isNoCharge ? (
                              <span className="text-slate-600 dark:text-slate-400 font-mono block">-</span>
                            ) : (
                              <NumericInput
                                min={0}
                                allowDecimals
                                value={l.unitPrice === 0 ? '' : l.unitPrice}
                                defaultValueOnBlur={0}
                                onChange={(v) => updateLine(l.key, { unitPrice: v === '' ? 0 : Number(v) })}
                                className={numberBox}
                              />
                            )}
                          </td>
                          <td className={cell}>
                            {l.rentalType === 'NORMAL' && !l.isNoCharge ? (
                              <NumericInput
                                min={1}
                                allowDecimals={false}
                                value={l.rounds}
                                defaultValueOnBlur={1}
                                onChange={(v) => v !== '' && updateLine(l.key, { rounds: Math.max(1, Number(v)) })}
                                className={numberBox}
                              />
                            ) : (
                              <span className="text-slate-600 dark:text-slate-400 font-mono">{l.rentalType === 'DAILY' ? `${linePeriods(l)} วัน` : '-'}</span>
                            )}
                          </td>
                          <td className="px-1 text-right font-mono font-bold">
                            {l.isNoCharge ? '-' : formatBaht(round2(l.quantity * l.unitPrice * linePeriods(l)))}
                          </td>
                          <td className={cell}>
                            <button
                              type="button"
                              onClick={() => setLines((prev) => prev.filter((x) => x.key !== l.key))}
                              className="p-1 rounded-lg text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 cursor-pointer"
                              title="ลบรายการ"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      ))
                    : goodsLines.map((l, index) => (
                        <tr key={`${l.name}-${index}`}>
                          <td className={`${cell} font-bold text-slate-600 dark:text-slate-400`}>{index + 1}</td>
                          <td className="px-1 font-bold text-slate-800 dark:text-slate-200 truncate">{l.name}</td>
                          <td className={`${cell} font-mono font-bold`}>{l.quantity.toLocaleString('th-TH')}</td>
                          <td className={`${cell} text-slate-700 dark:text-slate-300`}>{l.unit}</td>
                        </tr>
                      ))}
                </tbody>
              </table>
            </DataTableFrame>
          )}

          {/* 4. Bottom: customer + dates (new bill) and ย้อนกลับ on the left; the money and ชำระเงิน on the right */}
          <div className="shrink-0 border-t border-slate-200 dark:border-slate-700 p-2 flex flex-col sm:flex-row items-stretch sm:items-end justify-between gap-3">
            <div className="w-full sm:w-80 flex flex-col gap-2">
              {isNew && (
                <>
                  <div className="flex items-center gap-1.5">
                    <div className="flex-1 min-w-0">
                      <CustomerUnifiedSelector selectedCustomer={customer} customers={customers} onSelectCustomer={pickCustomer} />
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowAddCustomer(true)}
                      className={`${COMMAND_BUTTON_SIZE_CLASSES} shrink-0 inline-flex items-center border ${BUTTON_FUNCTION_COLOURS.save}`}
                      title="เพิ่มลูกค้าใหม่"
                    >
                      <UserPlus />
                      <span>เพิ่มลูกค้า</span>
                    </button>
                  </div>
                  {lines.some((l) => l.rentalType !== 'SALE') && (
                    <CartDatesButton
                      rentalDate={parseLocalDate(rentalDate)}
                      returnDate={parseLocalDate(returnDate)}
                      withDocumentDate={false}
                      onClick={() => setShowDates(true)}
                    />
                  )}
                </>
              )}
              <StepNavButton direction="back" onClick={onClose} className="self-start" />
            </div>
            <div className="w-full sm:w-80 flex flex-col gap-2">
              <div className="space-y-1 text-xs">
                {isNew && (
                  <div className="flex justify-between text-slate-600 dark:text-slate-400">
                    <span>ยอดสินค้าในบิล:</span>
                    <span className="font-mono font-bold text-slate-800 dark:text-slate-200">{formatBaht(goodsTotal)}</span>
                  </div>
                )}
                {bill && kind === 'DEPOSIT' && (
                  <>
                    <div className="flex justify-between text-slate-600 dark:text-slate-400">
                      <span>มัดจำที่รับแล้ว:</span>
                      <span className="font-mono font-bold text-slate-800 dark:text-slate-200">{formatBaht(Number(bill.heldDepositAmount || 0))}</span>
                    </div>
                    <div className="flex justify-between text-slate-600 dark:text-slate-400">
                      <span>มัดจำที่ยังไม่ได้รับ:</span>
                      <span className="font-mono font-bold text-red-700 dark:text-red-400">{formatBaht(Number(bill.depositOutstanding || 0))}</span>
                    </div>
                  </>
                )}
                {bill && kind === 'PAYMENT' && (
                  <div className="flex justify-between text-slate-600 dark:text-slate-400">
                    <span>ยอดค้างชำระ:</span>
                    <span className="font-mono font-bold text-red-700 dark:text-red-400">{formatBaht(owed)}</span>
                  </div>
                )}
              </div>
              <div className="space-y-1">
                <label className={fieldLabel}>{kind === 'PAYMENT' ? 'ยอดรับชำระ (บาท)' : 'ยอดเงินมัดจำที่รับ (บาท)'}</label>
                <NumericInput
                  min={0}
                  allowDecimals
                  value={amount === 0 ? '' : amount}
                  defaultValueOnBlur={0}
                  onChange={(v) => setAmount(v === '' ? 0 : round2(Number(v)))}
                  className={amountBox}
                />
              </div>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={onClose} className={`${COMMAND_BUTTON_SIZE_CLASSES} px-3 border ${BUTTON_FUNCTION_COLOURS.cancel}`}>
                  ยกเลิก
                </button>
                <StepNavButton direction="next" onClick={toPayment} disabled={!(amount > 0)}>
                  ชำระเงิน
                </StepNavButton>
              </div>
            </div>
          </div>
        </>
      ) : (
        // Step 2: the money, the same parts as the POS payment page
        <div className="flex-1 min-h-0 overflow-y-auto p-2 flex justify-center">
          <div className="w-full max-w-md flex flex-col gap-2">
            <div className="rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50/60 dark:bg-emerald-950/30 p-3 text-center">
              <span className="text-[11px] font-bold text-emerald-800 dark:text-emerald-300">{RECEIPT_KIND_FORM[kind]} · ยอดที่ต้องรับ</span>
              <h2 className="text-xl font-black tabular-nums text-emerald-700 dark:text-emerald-400">{formatBaht(amount)}</h2>
            </div>
            <PaymentMethodSelector
              selectedMethod={method}
              selectedMethods={pay.selectedMethods}
              onSelectMethod={pay.selectMethod}
              autoSelectFirst={false}
              showCredit={false}
              itemsPerRow={2}
            />
            {method && (
              <PaymentDynamicContent
                paymentMethod={method}
                targetAmount={pay.totals.restDue}
                receivedCashInput={cashInput}
                onReceivedCashInputChange={setCashInput}
                changeAmount={method === 'CASH' ? pay.totals.change : 0}
                bankRef={bankRef}
                onBankRefChange={setBankRef}
                bankQrUrl={business.bankQrDataUrl}
                promptPayId={promptPayId}
                onConfirmCash={pay.confirmCash}
                cashConfirmed={pay.cashConfirmed}
                split={pay.split}
                onClearSplit={pay.clearSplit}
                onOpenQr={pay.qr.open}
                focusCashSignal={pay.focusCash}
                cashConfirmEmptyAllowed={pay.cashConfirmEmptyAllowed}
              />
            )}
            <div className="flex items-center gap-2 pt-2 border-t border-slate-100 dark:border-slate-700">
              <StepNavButton direction="back" onClick={() => setStep(1)} className="flex-1 min-w-0" disabled={isSaving} />
              <button
                type="button"
                disabled={isSaving || !method}
                onClick={() => void issue()}
                className={`${COMMAND_BUTTON_SIZE_CLASSES} flex-1 min-w-0 inline-flex items-center justify-center border ${BUTTON_FUNCTION_COLOURS.save} disabled:opacity-50 disabled:cursor-not-allowed`}
              >
                <FileCheck />
                <span className="truncate">{isSaving ? 'กำลังออกใบเสร็จ...' : 'ออกใบเสร็จ'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      <SignaturePad isOpen={signing} onClose={() => setSigning(false)} onSave={setSignature} value={signature} />

      <QrPaymentDialog
        isOpen={pay.qr.isOpen}
        onClose={pay.qr.close}
        amount={pay.qr.amount}
        editable={pay.qr.editable}
        promptPayId={promptPayId}
        bankQrUrl={business.bankQrDataUrl}
        onConfirm={pay.qr.confirm}
      />

      {isNew && (
        <>
          <NewCustomerModal isOpen={showAddCustomer} onClose={() => setShowAddCustomer(false)} onSave={handleAddCustomer} />
          <CartDatesModal
            isOpen={showDates}
            onClose={() => setShowDates(false)}
            rentalDate={parseLocalDate(rentalDate)}
            returnDate={parseLocalDate(returnDate)}
            withDocumentDate={false}
            onRentalDate={(d) => setRentalDate(getLocalDateString(d))}
            onReturnDate={(d) => setReturnDate(getLocalDateString(d))}
          />
        </>
      )}

      <PostSavePrintModal
        isOpen={Boolean(printing)}
        title={printing?.title || ''}
        forms={printing?.forms || []}
        defaultSelected={printing?.forms.map((f) => f.name)}
        printTitle={printing?.docNo}
        onClose={() => {
          setPrinting(null)
          void onSaved()
        }}
      />
    </div>
  )
}
