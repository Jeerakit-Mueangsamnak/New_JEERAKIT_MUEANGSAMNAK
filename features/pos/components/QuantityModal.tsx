'use client'

import React, { useState } from 'react'
import { Calendar, AlertTriangle, Layers, ShoppingCart } from 'lucide-react'
import { Product } from '@/lib/types/rental-pos'
import { AppModal, AppModalHeader, AppModalBody, AppModalFooter } from '@/components/common/AppModal'
import { CustomDatePicker, getLocalDateString } from '@/components/common/CustomDatePicker'
import { NumericInput } from '@/components/common/NumericInput'
import { QuickQuantityGrid } from '@/features/pos/components/QuickQuantityGrid'
import { SettingsSwitch } from '@/features/settings/components/SettingsRows'

export type CartRentalType = 'NORMAL' | 'DAILY' | 'SALE'

export function calculateBillableDays(startStr: string, endStr: string, mode: string = 'START_DATE_IS_DAY_ONE'): number {
  if (!startStr || !endStr) return 1
  const start = new Date(startStr)
  const end = new Date(endStr)
  const diffTime = end.getTime() - start.getTime()
  const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24))
  if (mode === 'START_DATE_IS_DAY_ONE') {
    return Math.max(1, diffDays + 1)
  }
  return Math.max(1, diffDays)
}

interface QuantityModalProps {
  product: Product
  mode?: 'RENT' | 'SALE'
  onAdd: (itemData: {
    product: Product
    rentalType: CartRentalType
    quantity: number
    unitPrice: number
    usageCount: number
    dailyStartDate?: Date
    dailyEndDate?: Date
    billableDays?: number
    /** Column nuts (owner 2026-12-15): how many nuts go with this column; null = switch off / not a column. */
    nutQuantity?: number | null
  }) => void
  onClose: () => void
  /** A column of หมวด แบบเสา: its nut size, nuts per column and the nut product (null = not set up in สินค้า). */
  nutPlan?: { inch: number; perColumn: number; nutName: string | null; nutFree: number } | null
  /** Editing a column line: its nut switch and nut count. */
  initialNut?: { on: boolean; quantity: number }
  /** Quotation mode: more than the free stock may be quoted (warning only). */
  allowOverStock?: boolean
  /** Editing a cart line: open with its values (dates as YYYY-MM-DD). */
  initial?: {
    quantity: number
    unitPrice: number
    usageCount?: number
    dailyStartDate?: string
    dailyEndDate?: string
  }
  /** Text of the confirm button (default: เพิ่มลงตะกร้า). */
  submitLabel?: string
}

export function QuantityModal({
  product,
  mode = 'RENT',
  onAdd,
  onClose,
  allowOverStock = false,
  initial,
  submitLabel = 'เพิ่มลงตะกร้า',
  nutPlan = null,
  initialNut,
}: QuantityModalProps) {
  const defaultDays = 1
  const calculationMode = 'START_DATE_IS_DAY_ONE'

  const isSale = mode === 'SALE' || (mode !== 'RENT' && product.rentalType === 'SALE')
  const isDaily = !isSale && (product.calculationType === 'PER_DAY' || product.rentalType === 'DAILY')
  const rentalType: CartRentalType = isSale ? 'SALE' : isDaily ? 'DAILY' : 'NORMAL'

  const normalPrice = product.normal_price ?? product.normalPrice ?? 0
  const dailyPrice = product.daily_price ?? product.dailyPrice ?? 0
  const salePrice = product.salePrice ?? product.sale_price ?? 0
  const rentPrice = product.rentPrice !== undefined && product.rentPrice !== null
    ? product.rentPrice
    : (isDaily ? dailyPrice : normalPrice)

  const initialUnitPrice = isSale ? salePrice : rentPrice
  const stockValue = Number(product.availableQuantity ?? product.available_qty ?? 0)
  const available = Number.isFinite(stockValue) && stockValue > 0 ? stockValue : 0
  const productName = product.product_name || product.name || ''
  const productCode = product.product_code || product.code || ''
  const unitName = product.unit_name || product.unit || 'ชิ้น'

  const [selectedQty, setSelectedQty] = useState<number | null>(initial ? (initial.quantity <= 50 ? initial.quantity : null) : 1)
  const [pendingConfirm, setPendingConfirm] = useState<boolean>(false)
  const [inputQty, setInputQty] = useState<number | ''>(initial ? initial.quantity : 1)
  const [unitPrice, setUnitPrice] = useState<number | ''>(initial ? initial.unitPrice : initialUnitPrice)
  const [usageCount, setUsageCount] = useState<number | ''>(initial?.usageCount ?? 1)

  // Column nuts (owner 2026-12-15): switch in the box's name, on at first; the box starts with columns × nuts per
  // column and follows the column count, and can be typed over. Works only while the switch is on.
  const nutReady = Boolean(nutPlan && nutPlan.nutName) && !isSale
  const [nutOn, setNutOn] = useState<boolean>(nutReady && (initialNut ? initialNut.on : true))
  const autoNuts = (qty: number | '') => (nutPlan ? Math.max(0, typeof qty === 'number' ? qty : 0) * nutPlan.perColumn : 0)
  const [nutQty, setNutQty] = useState<number | ''>(initialNut?.on ? initialNut.quantity : autoNuts(initial ? initial.quantity : 1))
  const setQuantity = (val: number | '') => {
    setInputQty(val)
    setNutQty(autoNuts(val))
  }
  const nutCount = typeof nutQty === 'number' ? nutQty : 0
  const nutShort = nutOn && nutPlan ? Math.max(0, nutCount - nutPlan.nutFree) : 0

  const today = new Date()
  const defaultEnd = new Date()
  defaultEnd.setDate(today.getDate() + Math.max(0, defaultDays - 1))

  const [startDate, setStartDate] = useState<string>(initial?.dailyStartDate || getLocalDateString(today))
  const [endDate, setEndDate] = useState<string>(initial?.dailyEndDate || getLocalDateString(defaultEnd))

  const billableDays = rentalType === 'DAILY'
    ? calculateBillableDays(startDate, endDate, calculationMode)
    : 1
  const dailyDateError = rentalType !== 'DAILY'
    ? null
    : !startDate || !endDate
      ? 'กรุณาระบุวันเริ่มและวันสิ้นสุดการเช่า'
      : endDate < startDate
        ? 'วันสิ้นสุดต้องไม่ก่อนวันเริ่มต้น'
        : null

  const numericQtyForWarning = typeof inputQty === 'number' ? inputQty : 0
  const isOverAvailable = numericQtyForWarning > available

  const handleNumberButtonClick = (num: number) => {
    if (selectedQty === num && pendingConfirm) {
      submitItem(num)
    } else {
      setSelectedQty(num)
      setQuantity(num)
      setPendingConfirm(true)
    }
  }

  const submitItem = (qtyToUse?: number | '') => {
    if (dailyDateError) return

    const finalQty =
      typeof qtyToUse === 'number' && qtyToUse > 0
        ? qtyToUse
        : Math.max(1, typeof inputQty === 'number' ? inputQty : (parseInt(String(inputQty), 10) || 1))

    if (finalQty <= 0) return

    const finalPrice = Math.max(
      0,
      typeof unitPrice === 'number' ? unitPrice : (parseFloat(String(unitPrice)) || 0)
    )
    const finalUsage = Math.max(
      1,
      typeof usageCount === 'number' ? usageCount : (parseInt(String(usageCount), 10) || 1)
    )

    onAdd({
      product,
      rentalType,
      quantity: finalQty,
      unitPrice: finalPrice,
      usageCount: rentalType === 'NORMAL' ? finalUsage : 1,
      dailyStartDate: rentalType === 'DAILY' ? new Date(startDate) : undefined,
      dailyEndDate: rentalType === 'DAILY' ? new Date(endDate) : undefined,
      billableDays: rentalType === 'DAILY' ? billableDays : 1,
      nutQuantity: nutReady && nutOn ? Math.max(0, nutCount) : null,
    })
    onClose()
  }

  const previewAmount = (
    (typeof unitPrice === 'number' ? unitPrice : (parseFloat(String(unitPrice)) || 0)) *
    (typeof inputQty === 'number' ? inputQty : (parseInt(String(inputQty), 10) || 0)) *
    (rentalType === 'DAILY'
      ? billableDays
      : rentalType === 'NORMAL'
        ? (typeof usageCount === 'number' ? usageCount : (parseInt(String(usageCount), 10) || 1))
        : 1)
  )

  return (
    <AppModal isOpen={true} onClose={onClose} size="md">
      <AppModalHeader
        onClose={onClose}
        icon={rentalType === 'SALE'
          ? <ShoppingCart className="w-5 h-5 text-violet-600 dark:text-violet-400" />
          : <Layers className="w-5 h-5 text-blue-600 dark:text-blue-400" />}
      >
        <div className="min-w-0">
          <h3 className="text-base font-extrabold text-slate-900 dark:text-slate-100 truncate">
            {productName}
          </h3>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            รหัส: {productCode} | สต็อกพร้อมใช้: <span className="font-semibold text-emerald-700 dark:text-emerald-400">{available} {unitName}</span>
          </p>
        </div>
      </AppModalHeader>

      <AppModalBody className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              ราคาต่อหน่วยในรายการนี้ (บาท)
            </label>
            <NumericInput
              value={unitPrice}
              onChange={(val) => setUnitPrice(val)}
              defaultValueOnBlur={0}
              min={0}
              allowDecimals={true}
              className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-semibold text-base focus:ring-2 focus:ring-emerald-500 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              จำนวนที่ต้องการ
            </label>
            <NumericInput
              value={inputQty}
              onChange={(val) => {
                setQuantity(val)
                setSelectedQty(typeof val === 'number' && val <= 50 ? val : null)
                setPendingConfirm(false)
              }}
              defaultValueOnBlur={1}
              min={1}
              allowDecimals={false}
              placeholder="1"
              className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-bold text-base focus:ring-2 focus:ring-emerald-500 focus:outline-none"
            />
          </div>
        </div>

        {isOverAvailable && (
          <div className="flex items-center gap-2 p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-900 text-xs">
            <AlertTriangle className="w-4 h-4 shrink-0 text-amber-700 dark:text-amber-400" />
            <span>
              {allowOverStock
                ? `จำนวนที่เลือก (${inputQty || 0}) มากกว่าสต็อกพร้อมใช้งาน (${available}) — เสนอราคาได้ แต่ต้องมีของพอตอนเปิดบิล`
                : `จำนวนที่เลือก (${inputQty || 0}) มากกว่าสต็อกพร้อมใช้งาน (${available}) ระบบฐานข้อมูลจะไม่อนุญาตให้สต็อกติดลบ`}
            </span>
          </div>
        )}

        {(rentalType === 'NORMAL' || (nutPlan && !isSale)) && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {rentalType === 'NORMAL' ? (
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  จำนวนรอบการใช้งาน
                </label>
                <NumericInput
                  value={usageCount}
                  onChange={(val) => setUsageCount(val)}
                  defaultValueOnBlur={1}
                  min={1}
                  allowDecimals={false}
                  placeholder="1"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-semibold focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                />
              </div>
            ) : (
              <div className="hidden sm:block" />
            )}

            {/* Column nuts (owner 2026-12-15): under จำนวนที่ต้องการ, the switch is in the box's name */}
            {nutPlan && !isSale && (
              <div>
                <div className="flex items-center gap-2 mb-1">
                  <SettingsSwitch
                    checked={nutOn}
                    onChange={setNutOn}
                    disabled={!nutReady}
                    label={`ใส่น็อต ${nutPlan.inch}" อัตโนมัติ`}
                  />
                  <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    {nutReady ? `น็อต ${nutPlan.inch}" (ต้นละ ${nutPlan.perColumn})` : `ไม่พบสินค้าน็อต ${nutPlan.inch}"`}
                  </span>
                </div>
                <NumericInput
                  aria-label={`จำนวนน็อต ${nutPlan.inch}"`}
                  value={nutOn ? nutQty : ''}
                  onChange={(val) => setNutQty(val)}
                  defaultValueOnBlur={0}
                  min={0}
                  allowDecimals={false}
                  disabled={!nutOn}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-semibold focus:ring-2 focus:ring-emerald-500 focus:outline-none disabled:bg-slate-100 dark:disabled:bg-slate-900 disabled:text-slate-400 disabled:cursor-not-allowed"
                />
              </div>
            )}
          </div>
        )}

        {nutShort > 0 && nutPlan && (
          <div role="alert" className="flex items-center gap-2 p-3 rounded-xl bg-red-50 dark:bg-red-950/40 text-red-800 dark:text-red-300 border border-red-200 dark:border-red-900 text-xs">
            <AlertTriangle className="w-4 h-4 shrink-0 text-red-700 dark:text-red-400" />
            <span>
              {`น็อต ${nutPlan.inch}"`} ในสต็อกไม่พอ: ต้องการ {nutCount} มี {nutPlan.nutFree} (ขาด {nutShort}) — ใส่เสาได้ แต่ต้องเช็คสต็อกน็อตก่อนชำระเงิน
            </span>
          </div>
        )}

        {rentalType === 'DAILY' && (
          <div className="bg-slate-50 dark:bg-slate-800/50 p-3 rounded-xl border border-slate-200 dark:border-slate-700 space-y-2.5">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-800 dark:text-slate-200">
              <Calendar className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              <span>กำหนดช่วงวันที่เช่า</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <span className="text-xs text-slate-600 dark:text-slate-400 block mb-1">วันเริ่มเช่า</span>
                <CustomDatePicker
                  value={startDate ? new Date(startDate) : null}
                  onChange={(d) => setStartDate(d ? getLocalDateString(d) : '')}
                  align="left"
                  placeholder="วัน/เดือน/ปี"
                />
              </div>
              <div>
                <span className="text-xs text-slate-600 dark:text-slate-400 block mb-1">วันสิ้นสุดเช่า</span>
                <CustomDatePicker
                  value={endDate ? new Date(endDate) : null}
                  onChange={(d) => setEndDate(d ? getLocalDateString(d) : '')}
                  align="right"
                  placeholder="วัน/เดือน/ปี"
                />
              </div>
            </div>
            {dailyDateError ? (
              <div role="alert" className="text-xs font-semibold text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 px-3 py-2 rounded-lg border border-red-200 dark:border-red-900">
                {dailyDateError}
              </div>
            ) : (
              <div className="text-xs font-medium text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-950/50 px-3 py-2 rounded-lg border border-blue-100 dark:border-blue-900">
                ระยะเวลา: <span className="font-bold text-sm">{billableDays} วัน</span> ({startDate} ถึง {endDate})
              </div>
            )}
          </div>
        )}

        {rentalType === 'SALE' && (
          <div className="flex items-start gap-2.5 rounded-xl border border-violet-200 bg-violet-50 p-3 text-xs text-violet-800 dark:border-violet-900 dark:bg-violet-950/30 dark:text-violet-200">
            <ShoppingCart className="w-4 h-4 mt-0.5 shrink-0" />
            <div>
              <p className="font-bold">รายการขาย — ไม่ต้องคืนสินค้า</p>
              <p className="mt-0.5">คิดราคา = จำนวน × ราคาต่อหน่วย และเมื่อบันทึกบิลสำเร็จจะตัดสต็อกออกถาวร</p>
            </div>
          </div>
        )}

        <QuickQuantityGrid
          selected={selectedQty}
          pendingConfirm={pendingConfirm}
          onPick={handleNumberButtonClick}
          onConfirm={handleNumberButtonClick}
        />
      </AppModalBody>

      <AppModalFooter>
        <div className="flex-1 flex items-center justify-between w-full">
          <div className="text-xs">
            <span className="text-slate-600 dark:text-slate-400">ราคารวม: </span>
            <span className="text-base font-extrabold text-blue-600 dark:text-blue-400">
              {previewAmount.toLocaleString('th-TH', { minimumFractionDigits: 2 })} บาท
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 font-bold text-xs transition-colors cursor-pointer"
            >
              ยกเลิก
            </button>
            <button
              type="button"
              onClick={() => submitItem(inputQty)}
              disabled={Boolean(dailyDateError) || (isOverAvailable && !allowOverStock)}
              className="px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-xs shadow-lg shadow-emerald-500/30 transition-all hover:scale-[1.02] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              {submitLabel}
            </button>
          </div>
        </div>
      </AppModalFooter>
    </AppModal>
  )
}
