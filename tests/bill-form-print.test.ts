import { describe, expect, it } from 'vitest'
import {
  billFormDocumentNames,
  isBillFormTemplate,
  pickBillFormTemplate,
  pickQuotationPrintTemplate,
  renderBillFormPagesHtml,
  renderQuotationA4PagesHtml,
  renderReturnFormPagesHtml,
  type ReturnFormData,
  FINE_FORM_NAME,
  fineFormTotals,
  renderFineFormPagesHtml,
  type FineFormData,
} from '@/features/documents/utils/transaction-print'
import type { DocumentName } from '@/features/documents/api/template-library-repository'
import type { Quotation } from '@/lib/types/rental-pos'
import type { DocumentTemplate } from '@/lib/types/document'
import type { BillTemplateData } from '@/features/documents/utils/rental-bill-print'
import { renderDocumentTemplate, FORM_FONT_FAMILY } from '@/features/documents/utils/documentRenderer'
import { PAPER_MARGIN_MM } from '@/lib/print/paper-margin'

// A shop form that draws its own 20 item rows, like the JEERAKIT ใบส่งของ/ใบเสร็จรับเงิน.
const rows = Array.from({ length: 20 }, (_, i) =>
  `<tr><td>{{items.${i + 1}.no}}</td><td>{{items.${i + 1}.name}}</td><td>{{items.${i + 1}.quantity}}</td><td>{{items.${i + 1}.unit}}</td><td>{{items.${i + 1}.price}}</td><td>{{items.${i + 1}.rental}}</td><td>{{items.${i + 1}.amount}}</td></tr>`
).join('')
const schema = `<div><span>{{document.number}}</span><span>{{document.date}}</span><span>{{document.rental_end_date}}</span>`
  + `<table><tbody>${rows}</tbody></table>`
  + `<span id="sub">{{bill.subtotal}}</span><span id="dep">{{bill.deposit_amount}}</span><span id="due">{{bill.total_payable}}</span>`
  + `<span id="words">({{bill.total_payable_text}})</span><span id="page">{{document.page}}</span></div>`

const form = (over: Partial<DocumentTemplate> = {}): DocumentTemplate => ({
  id: 'tpl-1',
  name: 'ใบส่งของ/ใบเสร็จรับเงิน',
  category: 'ใบส่งของ/ใบเสร็จรับเงิน',
  targetGroup: 'BILL',
  source: 'CONVERTED_IMPORT',
  fileType: 'HTML',
  templateSchema: schema,
  paperSize: 'A4',
  orientation: 'PORTRAIT',
  pageCount: 1,
  version: 1,
  isDefault: false,
  ...over,
}) as DocumentTemplate

const bill = (itemCount: number): BillTemplateData => ({
  customerName: 'ลูกค้า ก', billNo: 'B-001', billDate: '2026-11-07', headerRentalDate: '2026-11-07', headerReturnDate: '2026-11-20',
  items: Array.from({ length: itemCount }, (_, i) => ({
    name: `สินค้า ${i + 1}`, quantity: 2, unit: 'ชิ้น', price: 10,
    rentalType: i === 0 ? 'DAILY' : 'NORMAL', usageCount: 3, billableDays: 5, lineTotal: 60,
  })),
  subtotal: 1000, discount: 0, shippingFee: 0, taxAmount: 0, depositAmount: 500, grandTotal: 1000.1,
  paidAmount: 0, outstandingAmount: 1000.1,
})

describe('บิลพิมพ์ด้วยแบบฟอร์มของร้าน (POS › ประเภทเอกสาร)', () => {
  it('ยอดที่ต้องชำระ = ยอดบิล + ค่ามัดจำ เหมือนหน้าชำระเงิน และตัวอักษรตรงกัน', () => {
    const [page] = renderBillFormPagesHtml(bill(3), {}, form())
    expect(page).toContain('<span id="due">1,500.10</span>')
    expect(page).toContain('<span id="dep">500.00</span>')
    expect(page).toContain('หนึ่งพันห้าร้อยบาทสิบสตางค์')
    expect(page).not.toContain('(หนึ่งพันห้าร้อยบาทสิบสตางค์)')
    expect(page).toContain('<span id="page">1/1</span>')
    expect(page).toContain('7 พฤศจิกายน 2569')
    expect(page).toContain('20 พฤศจิกายน 2569')
  })

  it('เติมรายการลงช่องของฟอร์มเอง: ลำดับ ชื่อ จำนวน หน่วย ราคา การเช่า จำนวนเงิน แถวที่ไม่มีของเว้นว่าง', () => {
    const [page] = renderBillFormPagesHtml(bill(2), {}, form())
    expect(page).toContain('<tr><td>1</td><td>สินค้า 1</td><td>2</td><td>ชิ้น</td><td>10.00</td><td>5 วัน</td><td>60.00</td></tr>')
    expect(page).toContain('<tr><td>2</td><td>สินค้า 2</td><td>2</td><td>ชิ้น</td><td>10.00</td><td>3 รอบ</td><td>60.00</td></tr>')
    expect(page).toContain('<tr><td>3</td><td></td><td></td><td></td><td></td><td></td><td></td></tr>')
    expect(page).not.toContain('{{')
  })

  it('สินค้าวิธีคิดราคา "ไม่คิดเงิน" (owner 2026-11-09): แสดงเฉพาะจำนวนและหน่วย ราคา/หน่วย การเช่า และจำนวนเงินเป็น "-"', () => {
    const data = bill(2)
    data.items[1] = { ...data.items[1], name: 'น็อต 12นิ้ว', price: 0, lineTotal: 0, isNoCharge: true, unit: 'ตัว' }
    const [page] = renderBillFormPagesHtml(data, {}, form())
    expect(page).toContain('<tr><td>2</td><td>น็อต 12นิ้ว</td><td>2</td><td>ตัว</td><td>-</td><td>-</td><td>-</td></tr>')
    // a charged line of the same bill keeps its figures
    expect(page).toContain('<tr><td>1</td><td>สินค้า 1</td><td>2</td><td>ชิ้น</td><td>10.00</td><td>5 วัน</td><td>60.00</td></tr>')
  })

  it('สินค้าเช่ารายวัน: ต่อท้ายชื่อด้วยวันเริ่มเช่าและกำหนดคืน (วัน เดือนย่อ พ.ศ.)', () => {
    const data = bill(2)
    data.items[0] = { ...data.items[0], name: 'นั่งร้าน 1.7(ชุด)', dailyStartDate: '2026-11-09', dailyEndDate: '2026-11-15' }
    data.items[1] = { ...data.items[1], dailyStartDate: '2026-11-09', dailyEndDate: '2026-11-15' }
    const [page] = renderBillFormPagesHtml(data, {}, form())
    expect(page).toContain('<td>นั่งร้าน 1.7(ชุด)(เริ่มเช่า 9 พ.ย. 2569 กำหนดคืน 15 พ.ย. 2569)</td>')
    expect(page).toContain('<td>สินค้า 2</td>')
  })

  it('จัดการหมายเหตุ ผู้ลงนาม เลขบัญชี โลโก้ และวงเล็บยอดเงินภาษาไทยในแบบฟอร์มบิล', () => {
    const html = renderDocumentTemplate(
      '<div><img src="{{business.logo_url}}" style="display:block;width:100%;height:auto;max-height:125px;object-fit:contain;">'
        + '<div>{{document.custom_terms}}</div><span>{{business.bank_name}}</span><span>{{business.bank_account_number}}</span>'
        + '<span>{{business.authorized_person}}</span><b>({{bill.total_payable_text}})</b></div>',
      {},
      'B-001',
      '10 พ.ย. 2569',
      'บรรทัดแรก\nบรรทัดสอง',
      {
        bankName: 'ธนาคารตัวอย่าง',
        bankAccountNumber: '123-456-7890',
        authorizedPerson: 'ผู้มีอำนาจลงนาม',
        logoUrl: '/shop-logo.png',
      },
      { grandTotal: 1250, totalPayable: 1250 }
    )

    expect(html).toContain('max-height:150px !important')
    expect(html).toContain('white-space:pre-line')
    expect(html).toContain('line-height:1.45')
    expect(html).toContain('white-space:nowrap')
    expect(html).toContain('overflow-wrap:anywhere')
    expect(html).toContain('<b>หนึ่งพันสองร้อยห้าสิบบาทถ้วน</b>')
    expect(html).not.toContain('(หนึ่งพันสองร้อยห้าสิบบาทถ้วน)')
  })

  it('คอลัมน์ จำนวน หน่วย การเช่า: กว้างเท่าหัวตาราง ข้อความอยู่กลาง; จำนวนเงิน แคบลงแต่ชิดขวา; ส่วนที่เหลือไปที่รายการ', () => {
    const th = (w: number, text: number, label: string) =>
      `<th style="text-align:center; width:${w}px; padding-left:4px; padding-right:4px"><span style="display:inline-block; width:${text}px">${label}</span></th>`
    const td = (w: number, field: string) =>
      `<td style="text-align:right; width:${w}px; padding-left:4px; padding-right:4px"><span style="display:block; width:${w - 8}px; max-width:100%">{{items.1.${field}}}</span></td>`
    const head = `<tr>${th(40, 20, 'ลำดับ')}${th(280, 30, 'รายการ')}${th(64, 30, 'จำนวน')}${th(60, 25, 'หน่วย')}${th(80, 25, 'ราคา')}${th(94, 40, 'การเช่า')}${th(128, 50, 'จำนวนเงิน')}</tr>`
    const body = `<tr>${td(40, 'no')}${td(280, 'name')}${td(64, 'quantity')}${td(60, 'unit')}${td(80, 'price')}${td(94, 'rental')}${td(128, 'amount')}</tr>`
    const [page] = renderBillFormPagesHtml(bill(1), {}, form({ templateSchema: `<div>{{document.number}}<table><thead>${head}</thead><tbody>${body}</tbody></table></div>` }))
    // จำนวน 30+8+8 = 46, หน่วย 25+16 = 41, การเช่า 40+16 = 56, จำนวนเงิน 72+16 = 88 (owner 2026-11-11)
    // → รายการ ได้เพิ่ม 18+19+38+40 = 115
    expect(page).toContain('<td style="text-align:center; width:46px; padding-left:4px; padding-right:4px"><span style="display:block; width:38px; max-width:100%">2</span></td>')
    expect(page).toContain('<td style="text-align:center; width:41px;')
    expect(page).toContain('<td style="text-align:center; width:56px;')
    expect(page).toContain('<th style="text-align:center; width:395px;')
    expect(page).toContain('<td style="text-align:right; width:395px; padding-left:4px; padding-right:4px"><span style="display:block; width:387px;')
    // จำนวนเงิน: narrower from its left edge, still right-aligned; ราคา stays
    expect(page).toContain('<td style="text-align:right; width:88px; padding-left:4px; padding-right:4px"><span style="display:block; width:80px;')
    expect(page).toContain('<td style="text-align:right; width:80px;')
    expect(page).not.toContain('width:128px')
  })

  it('เกิน 20 รายการ: หน้าใหม่บนฟอร์มเดิม ลำดับต่อกัน ยอดเงินอยู่หน้าสุดท้ายเท่านั้น', () => {
    const pages = renderBillFormPagesHtml(bill(25), {}, form())
    expect(pages).toHaveLength(2)
    expect(pages[0]).toContain('<span id="page">1/2</span>')
    expect(pages[0]).toContain('<span id="due"></span>')
    expect(pages[0]).toContain('<span id="words"></span>')
    expect(pages[1]).toContain('<tr><td>21</td><td>สินค้า 21</td>')
    expect(pages[1]).toContain('<span id="due">1,500.10</span>')
    expect(pages[1]).toContain('<span id="page">2/2</span>')
  })

  it('ใบเสนอราคาแบบฟอร์มร้าน: ยอดที่ต้องชำระรวมมัดจำ', () => {
    const qForm = form({ id: 'tpl-q', name: 'ใบเสนอราคา', category: 'ใบเสนอราคา' })
    expect(pickQuotationPrintTemplate([form(), qForm])?.id).toBe('tpl-q')
    const q = {
      id: 'q1', quotationNo: 'QT-1', quotationDate: '2026-11-07', customerId: 'c1', customerName: 'ลูกค้า ก', phone: '081', customerAddress: '', customerTaxId: '',
      items: [{ productName: 'แบบคาน', quantity: 4, unitName: 'แผ่น', unitPrice: 10, rentalType: 'NORMAL', usageCountOrDays: 3 }],
      subtotal: 120, discountAmount: 0, shippingFee: 0, taxAmount: 0, depositAmount: 500, grandTotal: 120, vatEnabled: false,
    } as unknown as Quotation
    const [page] = renderQuotationA4PagesHtml(q, {}, qForm)
    expect(page).toContain('<tr><td>1</td><td>แบบคาน</td><td>4</td><td>แผ่น</td><td>10.00</td><td>3 รอบ</td><td>120.00</td></tr>')
    expect(page).toContain('<span id="due">620.00</span>')
    expect(page).toContain('QT-1')
  })

  it('สถานที่จัดส่ง: ใช้เฉพาะที่พิมพ์ในบิล ไม่ดึงที่อยู่ลูกค้ามาใส่', () => {
    const t = form({ templateSchema: '<div>{{document.number}}<span id="site">{{document.site_name}}</span></div>' })
    const withAddress = { ...bill(1), customerAddress: '99 ถนนลูกค้า' }
    expect(renderBillFormPagesHtml(withAddress, {}, t)[0]).toContain('<span id="site"></span>')
    expect(renderBillFormPagesHtml({ ...withAddress, siteName: ' หน้างาน <A> ' }, {}, t)[0]).toContain('<span id="site">หน้างาน &lt;A&gt;</span>')
  })

  it('ใช้ได้เฉพาะฟอร์มแท็บแบบฟอร์มบิลที่มีช่องข้อมูล (PDF ที่เป็นภาพทั้งหน้าใช้ไม่ได้)', () => {
    expect(isBillFormTemplate(form())).toBe(true)
    expect(isBillFormTemplate(form({ templateSchema: '<div><img src="x" alt="หน้า 1"></div>' }))).toBe(false)
    expect(isBillFormTemplate(form({ targetGroup: 'CUSTOMER' }))).toBe(false)
  })

  it('เลือกฟอร์มตามชื่อเอกสาร: ตัวที่ตั้งเป็นค่าเริ่มต้นก่อน ไม่งั้นตัวใหม่สุด', () => {
    const newest = form({ id: 'tpl-new' })
    const older = form({ id: 'tpl-old' })
    expect(pickBillFormTemplate([newest, older], 'ใบส่งของ/ใบเสร็จรับเงิน')?.id).toBe('tpl-new')
    expect(pickBillFormTemplate([newest, form({ id: 'tpl-def', isDefault: true })], 'ใบส่งของ/ใบเสร็จรับเงิน')?.id).toBe('tpl-def')
    expect(pickBillFormTemplate([newest], 'บิลเช่า/ขาย')).toBeUndefined()
    expect(pickBillFormTemplate([newest], '')).toBeUndefined()
  })

  it('ดร็อปดาวน์ตะกร้า: เฉพาะชื่อในแท็บแบบฟอร์มบิลที่มีฟอร์มพิมพ์ได้', () => {
    const names = [
      { id: '1', targetGroup: 'BILL' as const, name: 'ใบส่งของ/ใบเสร็จรับเงิน' },
      { id: '2', targetGroup: 'BILL' as const, name: 'ใบแจ้งหนี้' },
      { id: '3', targetGroup: 'CUSTOMER' as const, name: 'สัญญาเช่า' },
    ]
    expect(billFormDocumentNames(names, [form()])).toEqual(['ใบส่งของ/ใบเสร็จรับเงิน'])
    // ใบรับคืนบางส่วน / ใบเช็คของ are printed from จัดการบิล, never offered in the POS cart
    const billPageNames = [
      { id: '4', targetGroup: 'BILL' as const, name: 'ใบรับคืนบางส่วน' },
      { id: '5', targetGroup: 'BILL' as const, name: 'ใบเช็คของ' },
    ]
    const billPageForms = billPageNames.map((n) => form({ id: `tpl-${n.id}`, name: n.name, category: n.name }))
    expect(billFormDocumentNames(billPageNames, billPageForms)).toEqual([])
  })
})

describe('ใบรับคืนบางส่วน (แบบฟอร์มร้าน, เอกสารเดียวรวมการชำระเงิน)', () => {
  const returnRows = Array.from({ length: 20 }, (_, i) =>
    `<tr><td>{{items.${i + 1}.no}}</td><td>{{items.${i + 1}.name}}</td><td>{{items.${i + 1}.returned}}</td><td>{{items.${i + 1}.normal}}</td><td>{{items.${i + 1}.damaged}}</td><td>{{items.${i + 1}.lost}}</td><td>{{items.${i + 1}.damage_fee}}</td></tr>`
  ).join('')
  const returnForm = form({
    id: 'tpl-ret', name: 'ใบรับคืนบางส่วน', category: 'ใบรับคืนบางส่วน',
    templateSchema: `<div><span id="no">{{document.number}}</span><span id="date">{{document.date}}</span><span id="due-date">{{document.rental_end_date}}</span><table><tbody>${returnRows}</tbody></table>`
      + `<span id="rent">{{return.rent}}</span><span id="damage">{{return.damage}}</span><span id="paid">{{return.paid_before}}</span>`
      + `<span id="dep">{{return.deposit_applied}}</span><span id="due">{{return.total_payable}}</span><span id="got">{{return.collected}}</span>`
      + `<span id="words">({{return.total_payable_text}})</span><span id="page">{{document.page}}</span></div>`,
  })
  const data = (itemCount: number): ReturnFormData => ({
    slipNo: 'RT-001', returnDate: '2026-11-19', scheduledReturnDate: '2026-11-20', rentalStartDate: '2026-11-07',
    customerName: 'ลูกค้า ก',
    items: Array.from({ length: itemCount }, (_, i) => ({ name: `สินค้า ${i + 1}`, returnedQty: 10, normalQty: 7, damagedQty: 2, lostQty: 1, damageFee: 450 })),
    rentFee: 2400, damageFee: 450, paidBefore: 1000, depositApplied: 500, collected: 1350,
  })

  it('ตาราง: ลำดับ รายการ คืนครั้งนี้ ปกติ ชำรุด หาย ค่าเสียหาย; ยอด: ค่าเช่า ค่าเสียหาย ชำระแล้ว หักมัดจำ ยอดที่ต้องชำระ รับชำระครั้งนี้', () => {
    const [page] = renderReturnFormPagesHtml(data(1), {}, returnForm)
    expect(page).toContain('<tr><td>1</td><td>สินค้า 1</td><td>10</td><td>7</td><td>2</td><td>1</td><td>450.00</td></tr>')
    expect(page).toContain('<tr><td>2</td><td></td><td></td><td></td><td></td><td></td><td></td></tr>')
    expect(page).toContain('<span id="rent">2,400.00</span>')
    expect(page).toContain('<span id="damage">450.00</span>')
    expect(page).toContain('<span id="paid">1,000.00</span>')
    expect(page).toContain('<span id="dep">500.00</span>')
    // ยอดที่ต้องชำระ = 2,400 + 450 − 1,000 − 500
    expect(page).toContain('<span id="due">1,350.00</span>')
    expect(page).toContain('<span id="got">1,350.00</span>')
    expect(page).toContain('หนึ่งพันสามร้อยห้าสิบบาทถ้วน')
    expect(page).not.toContain('(หนึ่งพันสามร้อยห้าสิบบาทถ้วน)')
    expect(page).toContain('<span id="no">RT-001</span>')
    expect(page).toContain('<span id="date">19 พฤศจิกายน 2569</span>')
    expect(page).toContain('<span id="due-date">20 พฤศจิกายน 2569</span>')
    expect(page).not.toContain('{{')
  })

  it('ยอดที่ต้องชำระไม่ติดลบ เมื่อชำระไว้เกินแล้ว', () => {
    const [page] = renderReturnFormPagesHtml({ ...data(1), paidBefore: 5000, collected: 0 }, {}, returnForm)
    expect(page).toContain('<span id="due">0.00</span>')
  })

  it('เกิน 20 รายการ: ต่อหน้าใหม่บนฟอร์มเดิม ลำดับต่อกัน ยอดเงินอยู่หน้าสุดท้าย', () => {
    const pages = renderReturnFormPagesHtml(data(21), {}, returnForm)
    expect(pages).toHaveLength(2)
    expect(pages[0]).toContain('<span id="rent"></span>')
    expect(pages[0]).toContain('<span id="words"></span>')
    expect(pages[0]).toContain('<span id="page">1/2</span>')
    expect(pages[1]).toContain('<tr><td>21</td><td>สินค้า 21</td><td>10</td>')
    expect(pages[1]).toContain('<span id="due">1,350.00</span>')
  })
})

describe('ใบชำระค่าปรับ (สินค้าหาย / ชำรุด ตอนรับคืน)', () => {
  const fineRows = Array.from({ length: 20 }, (_, i) =>
    `<tr><td>{{items.${i + 1}.no}}</td><td>{{items.${i + 1}.name}}</td><td>{{items.${i + 1}.delivered}}</td><td>{{items.${i + 1}.normal}}</td><td>{{items.${i + 1}.lost}}</td><td>{{items.${i + 1}.damaged}}</td><td>{{items.${i + 1}.fine_rate}}</td><td>{{items.${i + 1}.fine}}</td></tr>`
  ).join('')
  const fineForm = form({
    id: 'tpl-fine', name: FINE_FORM_NAME, category: FINE_FORM_NAME,
    templateSchema: `<div>{{document.number}}<table><tbody>${fineRows}</tbody></table>`
      + '<b id="d">{{fine.damage}}</b><b id="l">{{fine.lost}}</b><b id="t">{{fine.total}}</b><i>({{fine.total_text}})</i><span id="page">{{document.page}}</span></div>',
  })
  const fineData = (lines: FineFormData['lines']): FineFormData => ({ slipNo: 'RT-1', returnDate: '2026-11-09', customerName: 'ลูกค้า ก', lines })
  const line = (over: Partial<FineFormData['lines'][number]> = {}) => ({
    name: 'แบบเสา', deliveredQty: 10, normalQty: 6, damagedQty: 0, lostQty: 0, repairFeePerUnit: 100, replacementFeePerUnit: 500, ...over,
  })

  it('หนึ่งแถวต่อประเภทค่าปรับ: ชำรุดและหายของรายการเดียวกันแยกแถว อัตราของแต่ละแถวตรงกับประเภท', () => {
    const [page] = renderFineFormPagesHtml(fineData([line({ damagedQty: 2, lostQty: 1 }), line({ name: 'ข้อต่อ', deliveredQty: 4, normalQty: 4 })]), {}, fineForm)
    expect(page).toContain('<tr><td>1</td><td>แบบเสา</td><td>10</td><td>6</td><td></td><td>2</td><td>100.00</td><td>200.00</td></tr>')
    expect(page).toContain('<tr><td>2</td><td>แบบเสา</td><td></td><td></td><td>1</td><td></td><td>500.00</td><td>500.00</td></tr>')
    expect(page).not.toContain('ข้อต่อ')
    expect(page).toContain('<b id="d">200.00</b><b id="l">500.00</b><b id="t">700.00</b><i>เจ็ดร้อยบาทถ้วน</i>')
  })

  it('ไม่มีค่าปรับ = ไม่มีหน้า; เกิน 20 แถวต่อหน้าใหม่ ยอดรวมอยู่หน้าสุดท้าย', () => {
    expect(renderFineFormPagesHtml(fineData([line()]), {}, fineForm)).toEqual([])
    const pages = renderFineFormPagesHtml(fineData(Array.from({ length: 21 }, (_, i) => line({ name: `ไม้ ${i + 1}`, lostQty: 1 }))), {}, fineForm)
    expect(pages).toHaveLength(2)
    expect(pages[0]).toContain('<b id="t"></b>')
    expect(pages[1]).toContain('<tr><td>21</td><td>ไม้ 21</td>')
    expect(pages[1]).toContain('<b id="t">10,500.00</b>')
    expect(pages[1]).toContain('<span id="page">2/2</span>')
  })

  it('ยอดรวมค่าปรับตรงกับสูตรของตารางรับคืน (ชำรุด × ค่าซ่อม + หาย × ค่าทดแทน)', () => {
    expect(fineFormTotals([line({ damagedQty: 3, lostQty: 2 })])).toEqual({ damage: 300, lost: 1000, total: 1300 })
  })

  it('ใบชำระค่าปรับไม่อยู่ในรายการประเภทเอกสารของตะกร้า POS', () => {
    const names = [{ name: FINE_FORM_NAME, targetGroup: 'BILL' }, { name: 'ใบส่งของ/ใบเสร็จรับเงิน', targetGroup: 'BILL' }] as DocumentName[]
    expect(billFormDocumentNames(names, [fineForm, form()])).toEqual(['ใบส่งของ/ใบเสร็จรับเงิน'])
  })
})

describe('ที่อยู่ลูกค้ายาว + วันที่ใต้ช่องลงชื่อ (owner 2026-11-11)', () => {
  // Same shape as the shop's forms: address row, then an empty dotted line under it
  const addressForm =
    '<div style="font-size:12px; font-family:Tahoma"><div style="display:grid"><span>ที่อยู่:</span>' +
    '<span style="font-weight:400; white-space:pre; width:110px; padding-left:5px; padding-right:5px; overflow-x:hidden; text-overflow:ellipsis">{{customer.address}}</span></div>' +
    '<div style="display:grid"><span style="display:block"></span><span style="font-weight:400; width:200px; text-overflow:ellipsis"></span></div></div>'
  const lines = (html: string) =>
    Array.from(html.matchAll(/<span style="font-weight:400[^"]*">([^<]*)<\/span>/g), (m) => m[1])

  it('a long address carries on to the dotted line below, split between words, nothing lost', () => {
    const address = 'เลขที่ 4/2 หมู่ 5 ซอย - ถนน - ต.หนองหล่ม อ.ห้างฉัตร จ.ลำปาง 52190'
    const [first, second] = lines(renderDocumentTemplate(addressForm, { address }))
    expect(first.length).toBeGreaterThan(0)
    expect(second.length).toBeGreaterThan(0)
    expect(`${first} ${second}`).toBe(address)
  })

  it('a short address stays on its own line', () => {
    expect(lines(renderDocumentTemplate(addressForm, { address: 'เลขที่ 9' }))).toEqual(['เลขที่ 9', ''])
  })

  it('the floating date under a signature is centred on its box; the header date is untouched', () => {
    const html = renderDocumentTemplate(
      '<span style="width:134px; white-space:nowrap">{{document.date}}</span>' +
        '<div style="position:absolute; width:104px; white-space:nowrap; overflow:visible">วันที่ {{document.date}}</div>',
      {},
      'DOC-1',
      '11 พฤศจิกายน 2569'
    )
    expect(html).toContain('<span style="width:134px; white-space:nowrap">11 พฤศจิกายน 2569</span>')
    expect(html).toMatch(/position:\s*absolute[^"]*;\s*display:\s*flex;\s*justify-content:\s*center;\s*text-align:\s*center">วันที่ 11 พฤศจิกายน 2569<\/div>/)
  })
})
describe('แบบฟอร์มทุกใบตอนพิมพ์ (owner 2026-11-11)', () => {
  const render = (html: string) => renderDocumentTemplate(html, {}, 'BL-1', '', '', {}, { items: [] }, undefined, 20)

  it('no background colour; a thin filled line prints as one standard 1px black line (owner 2026-11-12, 2026-11-20)', () => {
    const out = render('<div style="background-color:rgb(238, 243, 248)">a</div><div style="background:#fffbeb">b</div><div style="background-color:rgb(23, 43, 75); height:1px"></div><div style="width:743px; height:0.375px; background-color:rgb(23, 43, 75)"></div>')
    expect(out).not.toMatch(/rgb\(238, 243, 248\)|#fffbeb|rgb\(23, 43, 75\)/)
    expect(out.match(/transparent/g)).toHaveLength(2)
    // The 0.375px bar under the shop details (lost in print) and a 1px bar both become the table lines' 1px line
    expect(out.match(/height:\s*0px;\s*border-top:\s*1px solid #000/g)).toHaveLength(2)
    expect(out).not.toMatch(/0\.375px|background-color:\s*#000/)
  })

  it('dotted / dashed underlines print as one plain line (owner 2026-11-20)', () => {
    const out = render('<span style="border-bottom-width:1px; border-bottom-style:dotted; border-bottom-color:rgb(114, 128, 153)">{{customer.name}}</span><div style="border-top:1px dashed #333">x</div>')
    expect(out).not.toMatch(/dotted|dashed/)
    expect(out).toMatch(/border-bottom-style:\s*solid/)
    expect(out).toMatch(/border-top:\s*1px solid #000/)
  })

  it('customer tax ID is printed with standard grouping dashes', () => {
    const out = renderDocumentTemplate('<span>{{customer.tax_id}}</span>', { taxId: '0000000000000' }, 'BL-1', '', '', {}, { items: [] })
    expect(out).toContain('0-0000-00000-00-0')
  })

  it('an underlined detail keeps its text line with the line just under it; the amount in words is never cut (owner 2026-11-20)', () => {
    const out = render(
      '<span style="display:block; height:17px; border-bottom-width:1px; border-bottom-style:dotted; overflow-x:hidden; overflow-y:hidden">{{customer.tax_id}}</span>' +
      '<span style="display:block; height:15px; white-space:nowrap; overflow:hidden">{{bill.total_payable_text}}</span>'
    )
    // An empty detail still has a text line (invisible character), so it stays level with its label
    expect(out).toMatch(/height:18px; line-height:17px">​<\/span>/)
    // The amount in words keeps its box (level with the form's text beside it) and is not cut
    expect(out).toMatch(/height:15px; white-space:nowrap; overflow:visible/)
  })

  it('a long address still carries on to the line below the underlined ที่อยู่ (owner 2026-11-11, 2026-11-20)', () => {
    const out = renderDocumentTemplate(
      '<div><span style="width:60px; height:17px; border-bottom-width:1px; border-bottom-style:dotted; font-size:12px">{{customer.address}}</span></div><div><span></span><span style="height:17px; border-bottom-width:1px; border-bottom-style:dotted"></span></div>',
      { address: '123/45 หมู่ 6 ต.ป่าเซ่า อ.เมืองอุตรดิตถ์ จ.อุตรดิตถ์ 53000' }, 'BL-1', '', '', {}, { items: [] }
    )
    expect(out).toMatch(/จ\.อุตรดิตถ์ 53000<\/span>\s*$|53000<\/span><\/div>$/)
  })

  it('totals and the amount in words keep their right edge and are as wide as the VAT row needs; หมายเหตุ takes the room (owner 2026-11-20)', () => {
    const cell = (w: string, field: string) => `<div style="display:flex; width:${w}px; padding-right:6.04724px; padding-left:6.04724px; border-bottom-width:1px; border-bottom-style:solid">${field}</div>`
    const out = render(
      '<div style="display:grid; width:755.891px; column-gap:7.55906px; grid-template-columns:418.922px 329.422px">' +
        '<div style="width:450.141px; border-top-width:1px; border-top-style:solid; translate:0px 1.66299px">หมายเหตุ</div>' +
        '<div style="display:grid; width:298.953px; border-top-width:1px; border-top-style:solid; translate:30.2362px 1.92756px; grid-template-columns:170.078px 126.984px">' +
          cell('170.078', 'ยอดรวมทั้งหมด') + cell('126.984', '<span>{{bill.subtotal}}</span>') +
        '</div>' +
      '</div>' +
      '<div style="display:flex; width:298.953px; border-top-width:1px; border-top-style:solid; translate:457.323px 2.77953px"><span>{{bill.total_payable_text}}</span></div>'
    )
    // Columns: 130 + 12.09 + 8 and 80 + 12.09 + 8; the boxes lose the 46.87px they do not need on the left
    expect(out).toMatch(/width:252\.08px;[^"]*translate:77\.1092px 1\.92756px; grid-template-columns:150\.0945px 100\.0945px/)
    expect(out).toMatch(/width:150\.0945px[^>]*>ยอดรวมทั้งหมด/)
    expect(out).toMatch(/width:252\.08px;[^"]*translate:504\.196px 2\.77953px/)
    // หมายเหตุ up to the row's gap before the totals: 418.922 + 77.1092
    expect(out).toMatch(/width:496\.03px; border-top/)
  })

  it('a nudge under 1px on a lined box is dropped so its line meets the next one (owner 2026-11-20)', () => {
    const out = render('<div style="width:170px; border-right-width:1px; border-right-style:solid; translate:-0.793701px">a</div><div style="border-top-width:1px; border-top-style:solid; translate:-1.09606px 969.902px">b</div>')
    expect(out).toMatch(/translate:0px[;"]/)
    expect(out).toMatch(/translate:-1\.09606px 969\.902px/)
  })

  it('the logo drawn in the form fills its frame (not held to the frame width); the shop detail lines stay centred when wider than their box (owner 2026-11-20)', () => {
    const out = render(
      '<img style="display:block; width:268.344px; height:130.766px; object-fit:contain" src="https://example.com/logo.png" alt="โลโก้บริษัท">' +
      '<div style="text-align:center; width:476px; overflow-x:hidden; overflow-y:hidden"><h1><span style="white-space:pre; display:inline-block; width:472px">ชื่อร้าน</span></h1></div>'
    )
    expect(out).toMatch(/width:257\.61px; height:125\.535px; object-fit:contain; max-width:none; max-height:none/)
    expect(out).toMatch(/overflow:visible/)
    expect(out).toMatch(/display:inline-flex; justify-content:center/)
  })

  it('ลำดับ on a later page shows the whole number (21, not "2") in a box drawn for one digit', () => {
    const out = render('<table><tr><td><span style="width:6.5625px; max-width:100%; overflow:hidden; white-space:nowrap; text-overflow:ellipsis">{{items.1.no}}</span></td></tr></table>')
    expect(out).toMatch(/>21<\/span>/)
    expect(out).not.toMatch(/width:\s*6\.5625px|text-overflow/)
    expect(out).toMatch(/width:\s*auto/)
  })

  it('item field boxes take the height their line needs: the bottom of Thai text is not cut (owner 2026-11-19)', () => {
    const out = render('<table><tr><td style="height:22.5625px; overflow-y:hidden"><span style="display:block; width:274px; height:14px; min-height:14px; max-height:14px; overflow:hidden; text-overflow:ellipsis">{{items.1.name}}</span></td></tr></table>')
    // ...and sit 1px lower, like the VAT row's text (owner 2026-11-20)
    expect(out).toMatch(/width:274px; min-height:14px; overflow:hidden; text-overflow:ellipsis; height:auto; display:block; position:relative; top:1px">/)
    expect(out).not.toMatch(/(?:^|[;"\s])(?:max-)?height:\s*14px/)
    // The row keeps its height
    expect(out).toMatch(/<td style="height:22\.5625px/)
  })

  it('text the form drew on one line does not wrap (bank lines, หมายเหตุ lines); fields are untouched', () => {
    const out = render(
      '<div style="white-space:pre-wrap; width:249px; height:100px; overflow-x:hidden">ธนาคาร: ออมสิน\nเลขบัญชี: 0 2 0 4</div>' +
      '<span style="white-space:pre-wrap; width:100px; height:16px">{{customer.name}}</span>'
    )
    expect(out).toMatch(/white-space:\s*pre;[^"]*overflow:\s*visible[^"]*">ธนาคาร/)
    expect(out).toMatch(/white-space:\s*pre-wrap; width:\s*100px; height:\s*16px"><\/span>/)
  })

  it('the customer\'s empty "(        )" under the signature is a centred pair, not spread or wrapped', () => {
    const out = render(`<span style="white-space:pre-wrap; display:inline-block; width:170.453px; height:16px">(${' '.repeat(40)})</span>`)
    expect(out).toMatch(/white-space:\s*nowrap;\s*text-align:\s*center[^"]*">\(<span style="display:\s*inline-block;\s*width:\s*100px"><\/span>\)<\/span>/)
  })

  it('a picture from Settings that is not set (QR) prints nothing instead of a broken image', () => {
    const out = renderDocumentTemplate('<img src="{{business.qr_url}}" alt="qr"><img src="data:image/png;base64,AAAA" alt="logo">', {}, 'BL-1', '', '', { bankQrDataUrl: '' }, { items: [] })
    expect(out).not.toContain('alt="qr"')
    expect(out).toContain('alt="logo"')
  })
})

describe('ธนาคารและ QR ในฟอร์มมาจากหน้าตั้งค่า (owner 2026-11-11: ห้ามตายตัว)', () => {
  it('the bank lines print what Settings holds, on one line each, in the line\'s own font', () => {
    const out = renderDocumentTemplate(
      '<div style="white-space:pre-wrap; width:249px; height:100px; overflow-x:hidden">ธนาคาร: {{business.bank_name}}\nเลขบัญชี: {{business.bank_account_number}}\nชื่อบัญชี: {{business.bank_account_name}}</div><img src="{{business.qr_url}}" alt="">',
      {}, 'BL-1', '', '', { bankName: 'กสิกรไทย', bankAccountNumber: '123-4-56789-0', bankAccountName: 'ร้านทดสอบ', bankQrDataUrl: 'data:image/png;base64,QUJD' }, { items: [] }
    )
    expect(out).toMatch(/white-space:\s*pre;[^"]*overflow:\s*visible/)
    expect(out).toContain('<span style="white-space:nowrap">123-4-56789-0</span>')
    expect(out).toContain('กสิกรไทย')
    expect(out).toContain('ร้านทดสอบ')
    expect(out).toContain('src="data:image/png;base64,QUJD"')
    expect(out).not.toContain('font-size:0.9em')
  })
})

describe('one standard font on every form (owner 2026-11-11)', () => {
  it('Tahoma / Arial / quoted names all become Tahoma with the Thai web font behind it', () => {
    const tpl = [
      `<div style="color:#000; font-family:Tahoma, 'Noto Sans Thai', sans-serif; font-size:16px">ร้าน</div>`,
      `<div style="font-family:Arial, sans-serif; font-size:12px; font-weight:700">{{bill.total}}</div>`,
      `<div style="font-family:Tahoma; font-size:13px">วันที่ {{document.date}}</div>`,
      `<div style="font-family:&quot;TH Sarabun New&quot;, serif">x</div>`,
      `<style>.a { font-family: Garamond }</style>`,
    ].join('')
    const out = renderDocumentTemplate(tpl, {}, 'BL-1', '2026-11-11')
    const families = [...out.matchAll(/font-family\s*:\s*([^;"}]+(?:'[^']*'[^;"}]*)*)/g)].map((m) => m[1].trim())
    expect(families.length).toBe(5)
    expect(new Set(families)).toEqual(new Set([FORM_FONT_FAMILY]))
    expect(out).toContain('font-size:12px; font-weight:700')
    expect(out).not.toMatch(/Arial|Garamond|Sarabun/)
  })
})

describe('form paper margins 10 mm on all four sides (owner 2026-12-26)', () => {
  const sheet = (pad: number) =>
    `<div class="template-document"><div style="position:relative; width:793.688px; height:1122.52px; padding-top:${pad}px; padding-right:${pad}px; padding-bottom:${pad}px; padding-left:${pad}px; width:210mm; height:297mm"><div style="width:755.891px; height:1084.72px">ข้อความ</div></div></div>`

  it('a sheet drawn with 5 mm sides gets 10 mm on every side: drawing 190 × 277 mm', () => {
    expect(PAPER_MARGIN_MM).toBe(10)
    const out = renderDocumentTemplate(sheet(18.8976), {}, 'BL-1', '2026-11-11')
    // 10 mm left, right and top; the bottom padding only fills the sheet (297 − 10 − 0.95 × 287 mm)
    expect(out).toContain('padding-left:37.7953px; padding-right:37.7953px; padding-top:37.7953px; padding-bottom:54.2361px')
    // 190 / 200 mm wide, then 277 / 272.65 mm tall from its top: 10 mm of paper below
    expect(out).toMatch(/<div style="zoom:0\.95; transform-origin:top center; transform:scaleY\(1\.01595\); width:755\.891px/)
  })

  it('a sheet already at 10 mm on all sides, or a form without an A4 sheet, is left as it is', () => {
    expect(renderDocumentTemplate(sheet(37.7953), {}, 'BL-1', '2026-11-11')).not.toContain('zoom:')
    expect(renderDocumentTemplate('<div style="width:500px"><div style="width:400px">x</div></div>', {}, 'BL-1', '2026-11-11')).not.toContain('zoom:')
  })
})
