import { LINE_REMINDER_RULES } from '@/lib/line/config'
import { isTemplateKey, templateLabel } from '@/lib/line/templates'
import { thaiDateTime } from '@/features/settings/components/line/line-people-model'

/**
 * ประวัติ › การตรวจสอบ (owner 2026-12-02: "ทำอะไร / เหตุผล / รายละเอียด อ่านไม่ออก"): every LINE audit action in Thai and
 * the saved details as short Thai "label: value" parts. Internal ids are never shown; an unknown detail is left out.
 */
export const LINE_AUDIT_ACTION: Record<string, string> = {
  LINE_ALERT_PREFS_SAVE: 'ตั้งค่าแจ้งเตือนรายคน',
  LINE_CATALOG_SET: 'ตั้งค่ารายการสินค้าใน LINE',
  LINE_CATALOG_SAVE: 'บันทึกรายการสินค้าใน LINE',
  LINE_CHANNEL_UPDATE: 'บันทึกการเชื่อมต่อ LINE',
  LINE_CHANNEL_CLEAR: 'ล้างการเชื่อมต่อ LINE',
  LINE_CODE_REVOKE: 'ยกเลิกรหัสเชิญ',
  LINE_CONTACT_REJECT: 'ปฏิเสธคำขอลงทะเบียน',
  LINE_CONTACT_REVIEW_OK: 'ยืนยันการผูก LINE',
  LINE_CONTACT_UNLINK: 'ยกเลิกการผูก LINE',
  LINE_UNLINK: 'ยกเลิกการผูก LINE',
  LINE_DELIVERY_RETRY: 'ส่งข้อความซ้ำ',
  LINE_FINANCE_ENTRY: 'บันทึกรายรับรายจ่ายจาก LINE',
  LINE_INVITE_CREATE: 'สร้างลิงก์เชิญผูก LINE',
  LINE_LINK: 'ผูก LINE สำเร็จ',
  LINE_LINK_ATTEMPT: 'พยายามผูก LINE',
  LINE_LINK_CODE: 'ใช้รหัสผูก LINE',
  LINE_LINK_CODE_CREATE: 'สร้างรหัสผูก LINE',
  LINE_PAY_TAP: 'ลูกค้ากดชำระเงิน',
  LINE_REGISTER: 'ส่งคำขอลงทะเบียน',
  LINE_REGISTER_APPROVE: 'อนุมัติลงทะเบียน',
  LINE_REGISTER_NEED_INFO: 'ขอข้อมูลเพิ่ม',
  LINE_REMINDER_SEND: 'ส่งเตือนลูกค้า',
  LINE_RESTRICTION_SET: 'ระงับการใช้งาน',
  LINE_RESTRICTION_REVOKE: 'ยกเลิกการระงับ',
  LINE_RESTRICTION_AUTO: 'ระงับอัตโนมัติ',
  LINE_RETURN_REQUEST: 'ลูกค้าขอนัดส่งคืนสินค้า',
  LINE_APPOINT_REQUEST: 'ลูกค้าขอนัดหมาย',
  LINE_RICH_MENU_PUBLISH: 'ใช้งานเมนู LINE',
  LINE_RICH_MENU_CLEAR: 'ลบเมนู LINE',
  LINE_RICH_MENU_DESIGN_SAVE: 'แก้ไขเมนู LINE',
  LINE_RICH_MENU_DESIGN_RESET: 'คืนค่าเริ่มต้นเมนู LINE',
  LINE_SEND: 'ส่งข้อความ LINE',
  LINE_SHOP_MESSAGE: 'ร้านส่งข้อความ',
  LINE_SLIP_SUBMIT: 'ลูกค้าแนบสลิป',
  LINE_SLIP_APPROVE: 'ยืนยันสลิป',
  LINE_SLIP_REJECT: 'สลิปไม่ผ่าน',
  LINE_SLIP_SET_BILL: 'เปลี่ยนบิลของสลิป',
  LINE_STAFF_QR_CREATE: 'สร้าง QR ผูก LINE พนักงาน',
  LINE_STAFF_QR_SCAN: 'พนักงานสแกน QR',
  LINE_STAFF_REMINDER_SEND: 'ส่งเตือนพนักงาน',
  LINE_TASK_CREATE: 'สั่งงาน',
  LINE_TASK_ACCEPT: 'พนักงานรับงาน',
  LINE_TASK_STEP: 'พนักงานอัปเดตขั้นงาน',
  LINE_TASK_POSTBACK: 'พนักงานกดปุ่มงาน',
  LINE_TASK_STATUS: 'เปลี่ยนสถานะงาน',
  LINE_TASK_CANCEL: 'ยกเลิกงาน',
  LINE_TASK_WITHDRAW: 'ถอนงาน',
  SHOP_STAFF_CREATE: 'เพิ่มพนักงาน',
  SHOP_STAFF_UPDATE: 'แก้ไขพนักงาน',
  SHOP_STAFF_DELETE: 'ลบพนักงาน',
  CUSTOMER_CREATE: 'สร้างลูกค้า',
  CUSTOMER_DELETE: 'ลบลูกค้า',
}

export function lineAuditAction(code: string): string {
  return LINE_AUDIT_ACTION[code] ?? 'การทำงานอื่นของ LINE'
}

const yesNo = (v: unknown) => (v === true ? 'ใช่' : v === false ? 'ไม่' : null)
const baht = (v: unknown) => (typeof v === 'number' ? `${v.toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} บาท` : null)
const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' ? String(v) : null)
const pick = (map: Record<string, string>) => (v: unknown) => (typeof v === 'string' ? (map[v] ?? null) : null)
const when = (v: unknown) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? thaiDateTime(v) : null)

/** label + how to show the value; a value that cannot be shown in Thai returns null and is left out */
const FIELDS: ReadonlyArray<[string, string, (v: unknown) => string | null]> = [
  ['kind', 'ประเภท', pick({ CATEGORY: 'หมวดสินค้า', PRODUCT: 'สินค้า', CATEGORY_PRODUCTS: 'สินค้าทั้งหมวด', CUSTOMER: 'ลูกค้า', STAFF: 'พนักงาน', TEAM: 'พนักงานในระบบ', GENERAL: 'บุคคลทั่วไป', OWNER: 'เจ้าของ' })],
  ['cells', 'จำนวนช่อง', (v) => (typeof v === 'number' ? String(v) : null)],
  ['listed', 'แสดงใน LINE', yesNo],
  ['order', 'ลำดับ', text],
  ['rows', 'จำนวนรายการ', text],
  ['categories', 'จำนวนหมวด', (v) => (typeof v === 'number' ? String(v) : null)],
  ['products', 'จำนวนสินค้า', (v) => (typeof v === 'number' ? String(v) : null)],
  ['rule', 'เรื่อง', pick(Object.fromEntries(LINE_REMINDER_RULES.map((r) => [r.key, r.label])))],
  ['template', 'ข้อความ', (v) => (typeof v === 'string' && isTemplateKey(v) ? templateLabel(v) || null : null)],
  ['amount', 'ยอด', baht],
  ['approved_amount', 'ยอดที่รับ', baht],
  ['balance_due', 'ยอดค้าง', baht],
  ['name', 'ชื่อ', text],
  ['staff_code', 'รหัสพนักงาน', text],
  ['title', 'เรื่อง', text],
  ['stage_label', 'ขั้นงาน', text],
  ['purpose', 'สำหรับ', pick({ CUSTOMER: 'ลูกค้า', STAFF: 'พนักงาน', TEAM: 'พนักงานในระบบ' })],
  ['via', 'ช่องทาง', pick({ CODE: 'พิมพ์รหัส', INVITE: 'ลิงก์เชิญ', LIFF: 'ฟอร์มใน LINE', QR: 'สแกน QR', CHAT: 'แชต' })],
  ['channel', 'ช่องทาง', pick({ CODE: 'พิมพ์รหัส', INVITE: 'ลิงก์เชิญ', LIFF: 'ฟอร์มใน LINE', QR: 'สแกน QR', CHAT: 'แชต', CASH: 'เงินสด', TRANSFER: 'โอน', OTHER: 'อื่น ๆ' })],
  ['created', 'สร้างลูกค้าใหม่', yesNo],
  ['status', 'สถานะ', pick({ LINKED: 'ผูกแล้ว', UNLINKED: 'ไม่ได้ผูก', PENDING: 'รอตรวจ', APPROVED: 'ยืนยันแล้ว', REJECTED: 'ไม่ผ่าน', DONE: 'เสร็จแล้ว', CANCELLED: 'ยกเลิก' })],
  ['result', 'ผล', pick({ OK: 'สำเร็จ', PENDING: 'รอร้านตรวจ', NOT_OWNER: 'ไม่ใช่เจ้าของ', NOT_FOUND: 'ไม่พบ', SUSPENDED: 'ถูกระงับ', INVALID_INPUT: 'ข้อมูลไม่ถูกต้อง' })],
  ['match', 'เทียบลูกค้าเดิม', pick({ ONE: 'ตรง 1 คน', NONE: 'ไม่พบ', MANY: 'ตรงหลายคน' })],
  ['recipients', 'จำนวนผู้รับ', text],
  ['secret_changed', 'เปลี่ยน Channel Secret', yesNo],
  ['token_changed', 'เปลี่ยน Access Token', yesNo],
  ['http_status', 'รหัสตอบกลับจาก LINE', text],
  ['error', 'ข้อผิดพลาด', text],
  ['until', 'ถึง', when],
  ['expires_at', 'หมดอายุ', when],
  [
    'alerts',
    'แจ้งเตือนที่เปิด',
    (v) => (v && typeof v === 'object' ? `${Object.values(v as Record<string, { enabled?: boolean }>).filter((x) => x?.enabled === true).length} เรื่อง` : null),
  ],
]

/** The details of one audit row in Thai, or '-' when there is nothing a person can read. */
export function lineAuditDetail(data: unknown, reason: string | null): string {
  const parts: string[] = []
  if (reason && reason.trim()) parts.push(`เหตุผล: ${reason.trim()}`)
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const d = data as Record<string, unknown>
    for (const [key, label, show] of FIELDS) {
      if (!(key in d)) continue
      const v = show(d[key])
      if (v !== null) parts.push(`${label}: ${v}`)
    }
  }
  return parts.length ? parts.join(' · ') : '-'
}
