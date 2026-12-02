import { type LineTemplateKey } from './templates'

/**
 * One source for every LINE option: the Settings screens render from these lists, the
 * validator (lib/line/policy.ts) checks against them, and the worker maps rules to texts.
 * The database checks the same keys and ranges (_line_policy_check, migration 20261022090000).
 */

/** The two staff pages of การแจ้งเตือน (owner 2026-12-02): app members with their own LINE / the staff list (EMP…). */
export type LineAlertGroup = 'MEMBERS' | 'STAFF'

/** In-app notices (notifications.event_type) a staff member may also get on LINE (migration 20261202120000). */
export type LineAlertEventKey =
  | 'DELIVERY_DUE'
  | 'LOW_STOCK'
  | 'JOB_STEP'
  | 'JOB_ACCEPT_LATE'
  | 'LINE_PAY_TAP'
  | 'LINE_SLIP'
  | 'LINE_RETURN_REQUEST'
  | 'LINE_REGISTER_PENDING'
  | 'LINE_FRIEND_NEW'
export type LineAlertKey = LineReminderRuleKey | LineAlertEventKey

/** One person's switches: { KEY: { enabled, leadMinutes?, repeatDays? } }; a missing key = off. */
export type LineAlertPrefs = Partial<Record<LineAlertKey, LineReminderRuleSetting>>

/** Every notice a staff member can get on LINE, in the order of the page; due dates carry their own lead time. */
export const LINE_ALERT_SECTIONS: ReadonlyArray<{ title: string; items: ReadonlyArray<{ key: LineAlertKey; label: string; staffLabel?: string }> }> = [
  {
    title: 'กำหนดวัน',
    items: [
      { key: 'RENTAL_DUE_SOON', label: 'ใกล้ครบกำหนดคืน' },
      { key: 'RENTAL_DUE_TODAY', label: 'ครบกำหนดคืนวันนี้' },
      { key: 'RENTAL_OVERDUE', label: 'เลยกำหนดคืน' },
      { key: 'PAYMENT_DUE', label: 'ยอดค้างชำระ' },
      { key: 'APPOINTMENT_DUE', label: 'นัดหมาย', staffLabel: 'นัดหมาย (งานของตัวเอง)' },
      { key: 'DELIVERY_DUE', label: 'กำหนดส่งสินค้า' },
    ],
  },
  {
    title: 'ลูกค้าทาง LINE',
    items: [
      { key: 'LINE_PAY_TAP', label: 'ลูกค้ากดชำระเงิน' },
      { key: 'LINE_SLIP', label: 'ลูกค้าแนบสลิป' },
      { key: 'LINE_RETURN_REQUEST', label: 'ลูกค้าขอนัดส่งคืนสินค้า' },
      { key: 'LINE_REGISTER_PENDING', label: 'ลูกค้าลงทะเบียนใหม่' },
      { key: 'LINE_FRIEND_NEW', label: 'เพื่อนใหม่ใน LINE ร้าน' },
    ],
  },
  {
    title: 'งานและสินค้า',
    items: [
      { key: 'JOB_STEP', label: 'พนักงานอัปเดตงาน' },
      { key: 'JOB_ACCEPT_LATE', label: 'พนักงานยังไม่รับงาน' },
      { key: 'LOW_STOCK', label: 'สินค้าใกล้หมด' },
    ],
  },
]
export const LINE_ALERT_KEYS: readonly LineAlertKey[] = LINE_ALERT_SECTIONS.flatMap((s) => s.items.map((i) => i.key))

/** What reaches the owner's LINE: the in-app notices of 20261202120000 while แจ้งเตือนเจ้าของ is on; slip and return request have their own message (always). */
export const LINE_OWNER_ALERTS: ReadonlyArray<{ label: string; always?: true }> = [
  { label: 'นัดหมายใกล้ถึง' },
  { label: 'กำหนดส่งสินค้า' },
  { label: 'ใกล้ครบกำหนดคืน' },
  { label: 'เลยกำหนดคืน' },
  { label: 'ใกล้ครบกำหนดชำระ' },
  { label: 'สินค้าใกล้หมด' },
  { label: 'พนักงานอัปเดตงาน' },
  { label: 'พนักงานยังไม่รับงาน' },
  { label: 'ลูกค้ากดชำระเงิน' },
  { label: 'ลูกค้าลงทะเบียนใหม่' },
  { label: 'ลูกค้าแนบสลิป', always: true },
  { label: 'ลูกค้าขอนัดส่งคืนสินค้า', always: true },
]

/** Who receives a text (Settings › LINE › ข้อความ shows it and the chat preview): customers, staff, the owner only (owner 2026-11-29). */
export type LineTemplateAudience = 'พนักงาน' | 'ลูกค้า' | 'เจ้าของ'

/** The groups on the แก้ไขข้อความ page, by who receives the message (owner 2026-11-26: ลูกค้า / พนักงาน / เจ้าของ). */
export type LineTemplateCategory = 'CUSTOMER' | 'STAFF' | 'OWNER'
export const LINE_TEMPLATE_CATEGORIES: ReadonlyArray<{ id: LineTemplateCategory; label: string }> = [
  { id: 'CUSTOMER', label: 'ลูกค้า' },
  { id: 'STAFF', label: 'พนักงาน' },
  { id: 'OWNER', label: 'เจ้าของ' },
]

/** The sections inside each group (owner 2026-11-30: picked from a side arrow in the แก้ไขข้อความ dropdown). */
export type LineTemplateSection = 'REGISTER' | 'LINK' | 'MENU' | 'REMIND' | 'DELIVERY' | 'SLIP' | 'TASK' | 'ALERT' | 'COMMAND'
export const LINE_TEMPLATE_SECTIONS: Record<LineTemplateCategory, ReadonlyArray<{ id: LineTemplateSection; label: string }>> = {
  CUSTOMER: [
    { id: 'REGISTER', label: 'เพิ่มเพื่อน / ลงทะเบียน' },
    { id: 'LINK', label: 'ผูกบัญชี' },
    { id: 'MENU', label: 'เมนูแชท / สินค้า' },
    { id: 'REMIND', label: 'เตือนอัตโนมัติ' },
    { id: 'DELIVERY', label: 'จัดส่ง / คืนของ' },
    { id: 'SLIP', label: 'สลิป / ชำระเงิน' },
  ],
  STAFF: [
    { id: 'TASK', label: 'งานที่สั่ง' },
    { id: 'REMIND', label: 'เตือนอัตโนมัติ' },
  ],
  OWNER: [
    { id: 'ALERT', label: 'แจ้งเรื่องเข้า' },
    { id: 'COMMAND', label: 'คำสั่งในแชท' },
    { id: 'MENU', label: 'เมนูแชท' },
  ],
}

/** Texts the OWNER may reword in Settings › LINE › แก้ไขข้อความ. Each one is sent by real code (see where it is used). */
export const LINE_EDITABLE_TEMPLATES: ReadonlyArray<{ key: LineTemplateKey; label: string; to: LineTemplateAudience; category: LineTemplateCategory; section: LineTemplateSection }> = [
  { key: 'REGISTER_WELCOME', label: 'ข้อความต้อนรับเมื่อเพิ่มเพื่อน', to: 'ลูกค้า', category: 'CUSTOMER', section: 'REGISTER' },
  { key: 'REGISTER_RETRY', label: 'ขอชื่อและเบอร์อีกครั้ง', to: 'ลูกค้า', category: 'CUSTOMER', section: 'REGISTER' },
  { key: 'REGISTER_HOWTO', label: 'วิธีลงทะเบียน (ปุ่ม ลงทะเบียน เมื่อยังไม่มีฟอร์ม)', to: 'ลูกค้า', category: 'CUSTOMER', section: 'REGISTER' },
  { key: 'REGISTER_PENDING', label: 'ลงทะเบียนสำเร็จ รอร้านตรวจสอบ', to: 'ลูกค้า', category: 'CUSTOMER', section: 'REGISTER' },
  { key: 'REGISTER_NEED_INFO', label: 'ร้านขอข้อมูลเพิ่มเติม', to: 'ลูกค้า', category: 'CUSTOMER', section: 'REGISTER' },
  { key: 'REGISTER_APPROVED', label: 'ร้านอนุมัติแล้ว', to: 'ลูกค้า', category: 'CUSTOMER', section: 'REGISTER' },
  { key: 'REGISTER_REJECTED', label: 'ร้านปฏิเสธ', to: 'ลูกค้า', category: 'CUSTOMER', section: 'REGISTER' },
  { key: 'LINK_SUCCESS', label: 'ผูกบัญชีสำเร็จ', to: 'ลูกค้า', category: 'CUSTOMER', section: 'LINK' },
  { key: 'LINK_INVALID', label: 'ผูกบัญชีไม่สำเร็จ (รหัสไม่ถูกต้อง)', to: 'ลูกค้า', category: 'CUSTOMER', section: 'LINK' },
  { key: 'LINK_EXPIRED', label: 'รหัสหมดอายุ', to: 'ลูกค้า', category: 'CUSTOMER', section: 'LINK' },
  { key: 'LINK_LOCKED', label: 'ใส่รหัสผิดหลายครั้ง', to: 'ลูกค้า', category: 'CUSTOMER', section: 'LINK' },
  { key: 'LINK_TAKEN', label: 'LINE นี้ผูกกับบัญชีอื่นแล้ว', to: 'ลูกค้า', category: 'CUSTOMER', section: 'LINK' },
  { key: 'CATALOG_INTRO', label: 'แนะนำหมวดหมู่สินค้า', to: 'ลูกค้า', category: 'CUSTOMER', section: 'MENU' },
  { key: 'CATALOG_ITEMS_INTRO', label: 'แสดงรายการสินค้าในหมวด', to: 'ลูกค้า', category: 'CUSTOMER', section: 'MENU' },
  { key: 'CATALOG_EMPTY', label: 'ยังไม่มีรายการสินค้าให้แสดง', to: 'ลูกค้า', category: 'CUSTOMER', section: 'MENU' },
  { key: 'PRICE_INQUIRY_REPLY', label: 'ตอบเมื่อสอบถามราคา', to: 'ลูกค้า', category: 'CUSTOMER', section: 'MENU' },
  { key: 'PREORDER_INQUIRY_REPLY', label: 'ตอบเมื่อสอบถามสั่งสินค้าล่วงหน้า', to: 'ลูกค้า', category: 'CUSTOMER', section: 'MENU' },
  { key: 'CONTACT_SHOP', label: 'ติดต่อร้าน', to: 'ลูกค้า', category: 'CUSTOMER', section: 'MENU' },
  { key: 'SHOP_INFO', label: 'ข้อมูลร้านและเวลาทำการ', to: 'ลูกค้า', category: 'CUSTOMER', section: 'MENU' },
  { key: 'CUSTOMER_RETURN_REMINDER', label: 'แจ้งเตือนกำหนดคืน', to: 'ลูกค้า', category: 'CUSTOMER', section: 'REMIND' },
  { key: 'CUSTOMER_DUE_TODAY', label: 'แจ้งเตือนครบกำหนดคืนวันนี้', to: 'ลูกค้า', category: 'CUSTOMER', section: 'REMIND' },
  { key: 'CUSTOMER_OVERDUE', label: 'แจ้งเตือนเกินกำหนดคืน', to: 'ลูกค้า', category: 'CUSTOMER', section: 'REMIND' },
  { key: 'CUSTOMER_PAYMENT_DUE', label: 'แจ้งเตือนชำระเงิน', to: 'ลูกค้า', category: 'CUSTOMER', section: 'REMIND' },
  { key: 'CUSTOMER_APPOINTMENT', label: 'แจ้งเตือนนัดหมาย', to: 'ลูกค้า', category: 'CUSTOMER', section: 'REMIND' },
  { key: 'CUSTOMER_JOB_STEP', label: 'แจ้งความคืบหน้าการจัดส่ง', to: 'ลูกค้า', category: 'CUSTOMER', section: 'DELIVERY' },
  { key: 'SLIP_APPROVED', label: 'ร้านรับยอดจากสลิปแล้ว', to: 'ลูกค้า', category: 'CUSTOMER', section: 'SLIP' },
  { key: 'SLIP_REJECTED', label: 'ร้านยืนยันสลิปไม่ได้', to: 'ลูกค้า', category: 'CUSTOMER', section: 'SLIP' },
  { key: 'STAFF_NOTICE', label: 'แจ้งเตือนพนักงาน', to: 'พนักงาน', category: 'STAFF', section: 'REMIND' },
  { key: 'TASK_NEW', label: 'มอบหมายงานพนักงาน', to: 'พนักงาน', category: 'STAFF', section: 'TASK' },
  { key: 'TASK_ACCEPTED', label: 'ตอบกลับเมื่อรับงาน', to: 'พนักงาน', category: 'STAFF', section: 'TASK' },
  { key: 'TASK_STEP_DONE', label: 'แจ้งความคืบหน้า (ขั้นตอนงาน)', to: 'พนักงาน', category: 'STAFF', section: 'TASK' },
  { key: 'TASK_DONE', label: 'ตอบกลับเมื่องานเสร็จ', to: 'พนักงาน', category: 'STAFF', section: 'TASK' },
  { key: 'JOB_ACCEPT_REMINDER', label: 'เตือนเมื่อยังไม่รับงาน', to: 'พนักงาน', category: 'STAFF', section: 'REMIND' },
  { key: 'TASK_WITHDRAWN', label: 'ถอนงาน', to: 'พนักงาน', category: 'STAFF', section: 'TASK' },
  { key: 'TASK_CANCELLED', label: 'ยกเลิกงาน', to: 'พนักงาน', category: 'STAFF', section: 'TASK' },
  { key: 'TASK_ACCEPT_FIRST', label: 'ต้องกดรับงานก่อน', to: 'พนักงาน', category: 'STAFF', section: 'TASK' },
  { key: 'TASK_NOT_ALLOWED', label: 'งานนี้ไม่ได้มอบให้คุณ หรือปิดไปแล้ว', to: 'พนักงาน', category: 'STAFF', section: 'TASK' },
  { key: 'SLIP_OWNER_NEW', label: 'แจ้งเจ้าของเมื่อลูกค้าแนบสลิป', to: 'เจ้าของ', category: 'OWNER', section: 'ALERT' },
  { key: 'OWNER_SUMMARY', label: 'คำสั่ง #สรุปยอดวันนี้', to: 'เจ้าของ', category: 'OWNER', section: 'COMMAND' },
  { key: 'OWNER_TASK_SENT', label: 'คำสั่ง #สั่งงาน ส่งแล้ว', to: 'เจ้าของ', category: 'OWNER', section: 'COMMAND' },
  { key: 'OWNER_COMMAND_HELP', label: 'วิธีใช้คำสั่งในแชท', to: 'เจ้าของ', category: 'OWNER', section: 'COMMAND' },
  { key: 'OWNER_COMMAND_FAILED', label: 'คำสั่งทำไม่สำเร็จ', to: 'เจ้าของ', category: 'OWNER', section: 'COMMAND' },
  { key: 'RETURN_REQUEST_REPLY', label: 'ตอบเมื่อลูกค้าแจ้งนัดส่งคืนสินค้า', to: 'ลูกค้า', category: 'CUSTOMER', section: 'DELIVERY' },
  { key: 'RETURN_REQUEST_NO_BILL', label: 'แจ้งนัดคืนแต่ไม่มีสินค้าต้องคืน', to: 'ลูกค้า', category: 'CUSTOMER', section: 'DELIVERY' },
  { key: 'MENU_NOTHING', label: 'เมนูแชท: ไม่มีรายการ', to: 'ลูกค้า', category: 'CUSTOMER', section: 'MENU' },
  { key: 'MENU_NOT_ALLOWED', label: 'เมนูแชท: บัญชียังไม่ได้ยืนยัน', to: 'ลูกค้า', category: 'CUSTOMER', section: 'MENU' },
  { key: 'RETURN_REQUEST_OWNER', label: 'แจ้งเจ้าของเมื่อลูกค้าขอนัดคืน', to: 'เจ้าของ', category: 'OWNER', section: 'ALERT' },
  { key: 'OWNER_ORDER_HOWTO', label: 'เมนู สั่งงานด่วนพนักงาน', to: 'เจ้าของ', category: 'OWNER', section: 'MENU' },
]

/** Address parts the registration form can ask for (policies.line.register.required, OWNER decides which are a must). */
export const LINE_REGISTER_FIELDS = ['province', 'district', 'subdistrict', 'address', 'postcode'] as const
export type LineRegisterField = (typeof LINE_REGISTER_FIELDS)[number]
export const LINE_REGISTER_FIELD_LABELS: Record<LineRegisterField, string> = {
  province: 'จังหวัด',
  district: 'อำเภอ',
  subdistrict: 'ตำบล',
  address: 'ที่อยู่',
  postcode: 'รหัสไปรษณีย์',
}

/** Numeric field of a reminder rule shown in Settings. */
export interface LineReminderField {
  key: 'daysBefore' | 'repeatDays' | 'leadMinutes'
  label: string
  min: number
  max: number
  default: number
}

/**
 * How long before the due time a notice goes (owner 2026-11-26): minutes, hours and days; policies.line.*.leadMinutes.
 * Every rule that has a due time uses it (return, payment, appointment).
 */
export const LINE_LEAD_OPTIONS: ReadonlyArray<{ minutes: number; label: string }> = [
  { minutes: 5, label: '5 นาที' },
  { minutes: 10, label: '10 นาที' },
  { minutes: 15, label: '15 นาที' },
  { minutes: 20, label: '20 นาที' },
  { minutes: 25, label: '25 นาที' },
  { minutes: 30, label: '30 นาที' },
  { minutes: 60, label: '1 ชั่วโมง' },
  { minutes: 120, label: '2 ชั่วโมง' },
  { minutes: 180, label: '3 ชั่วโมง' },
  { minutes: 1440, label: '1 วัน' },
  { minutes: 2880, label: '2 วัน' },
  { minutes: 4320, label: '3 วัน' },
]
const LEAD_FIELD: LineReminderField = { key: 'leadMinutes', label: 'แจ้งล่วงหน้า', min: 5, max: 4320, default: 1440 }

/** The lead time a rule uses: leadMinutes, else the older daysBefore, else 1 day. */
export function ruleLeadMinutes(s: LineReminderRuleSetting | undefined): number {
  if (typeof s?.leadMinutes === 'number') return s.leadMinutes
  if (typeof s?.daysBefore === 'number' && s.daysBefore > 0) return Math.min(s.daysBefore * 1440, 4320)
  return 1440
}

export type LineReminderRuleKey = 'RENTAL_DUE_SOON' | 'RENTAL_DUE_TODAY' | 'RENTAL_OVERDUE' | 'PAYMENT_DUE' | 'APPOINTMENT_DUE'

/** Customer reminder rules (policies.line.reminders). All off until the OWNER switches one on. */
export const LINE_REMINDER_RULES: ReadonlyArray<{
  key: LineReminderRuleKey
  label: string
  template: LineTemplateKey
  fields: readonly LineReminderField[]
}> = [
  {
    key: 'RENTAL_DUE_SOON',
    label: 'ใกล้ครบกำหนดคืน',
    template: 'CUSTOMER_RETURN_REMINDER',
    fields: [LEAD_FIELD],
  },
  {
    key: 'RENTAL_DUE_TODAY',
    label: 'ครบกำหนดคืนวันนี้',
    template: 'CUSTOMER_DUE_TODAY',
    fields: [],
  },
  {
    key: 'RENTAL_OVERDUE',
    label: 'เลยกำหนดคืน',
    template: 'CUSTOMER_OVERDUE',
    fields: [{ key: 'repeatDays', label: 'เตือนซ้ำทุก (วัน)', min: 0, max: 30, default: 0 }],
  },
  {
    key: 'PAYMENT_DUE',
    label: 'ยอดค้างชำระ',
    template: 'CUSTOMER_PAYMENT_DUE',
    fields: [LEAD_FIELD, { key: 'repeatDays', label: 'เลยกำหนดแล้วเตือนซ้ำทุก (วัน)', min: 0, max: 30, default: 0 }],
  },
  {
    key: 'APPOINTMENT_DUE',
    label: 'นัดหมาย',
    template: 'CUSTOMER_APPOINTMENT',
    fields: [LEAD_FIELD],
  },
]

export interface LineReminderRuleSetting {
  enabled?: boolean
  /** minutes before the due time (LINE_LEAD_OPTIONS); wins over daysBefore */
  leadMinutes?: number
  daysBefore?: number
  repeatDays?: number
}
export type LineReminderSettings = Partial<Record<LineReminderRuleKey, LineReminderRuleSetting>>

/** Job steps the OWNER may tell the customer about (policies.line.customerStages). */
export const LINE_CUSTOMER_STAGES: ReadonlyArray<{ key: string; label: string }> = [
  { key: 'ACCEPT', label: 'พนักงานรับงานแล้ว' },
  { key: 'TRANSIT', label: 'กำลังเดินทาง (ออกส่ง / ออกเก็บ)' },
  { key: 'ARRIVED', label: 'ถึงหน้างานแล้ว' },
  { key: 'COMPLETED', label: 'ส่งเสร็จแล้ว' },
  { key: 'COLLECTED', label: 'เก็บสินค้าแล้ว' },
]

/** Single-number options of policies.line, with the range the database accepts. */
export const LINE_RESTRICTION_SCOPES = {
  ALL: 'ทุกการใช้งาน LINE', REGISTER: 'ลงทะเบียนและผูกบัญชี', CATALOG: 'ดูรายการสินค้า',
  INQUIRY: 'สอบถามราคาและสั่งล่วงหน้า', WORK: 'งานและการเงินผ่าน LINE', MESSAGES: 'รับข้อความจากระบบ',
} as const
export type LineRestrictionScope = keyof typeof LINE_RESTRICTION_SCOPES
export const LINE_NUMBER_OPTIONS = {
  interactionMaxPerMinute: { label: 'กดรวมได้ (ครั้ง/นาที)', min: 1, max: 120, default: 12 },
  interactionDuplicateSeconds: { label: 'เว้นการกดปุ่มเดิม (วินาที)', min: 1, max: 60, default: 3 },
  inquiryMaxPerWindow: { label: 'สอบถามราคาได้ต่อช่วง (ครั้ง)', min: 1, max: 60, default: 5 },
  inquiryWindowMinutes: { label: 'ช่วงเวลานับการสอบถามราคา (นาที)', min: 1, max: 60, default: 5 },
  registerCooldownMinutes: { label: 'เว้นการลงทะเบียนใหม่ (นาที)', min: 1, max: 1440, default: 5 },
  ownerNoticeCooldownMinutes: { label: 'เว้นแจ้งเจ้าของซ้ำต่อคน (นาที)', min: 1, max: 1440, default: 15 },
  abuseStrikeLimit: { label: 'ฝ่าฝืนก่อนระงับอัตโนมัติ (ครั้ง)', min: 1, max: 20, default: 3 },
  abuseWindowMinutes: { label: 'ช่วงเวลานับการฝ่าฝืน (นาที)', min: 1, max: 1440, default: 10 },
  abuseSuspendMinutes: { label: 'ระงับอัตโนมัตินาน (นาที)', min: 1, max: 1440, default: 15 },
  reminderHour: { label: 'เริ่มส่งเตือนลูกค้าตั้งแต่ (โมง)', min: 0, max: 23, default: 9 },
  acceptTimeoutMinutes: { label: 'เตือนพนักงานถ้ายังไม่รับงานภายใน (นาที)', min: 0, max: 1440, default: 0 },
  linkInviteTtlHours: { label: 'ลิงก์ผูก LINE ใช้ได้นาน (ชั่วโมง)', min: 1, max: 720, default: 72 },
  linkCodeTtlMinutes: { label: 'รหัสผูกแบบพิมพ์ใช้ได้นาน (นาที)', min: 2, max: 60, default: 10 },
  linkMaxFailures: { label: 'ใส่รหัสผิดได้ (ครั้ง)', min: 3, max: 10, default: 5 },
  linkLockMinutes: { label: 'ล็อกเมื่อผิดเกิน (นาที)', min: 5, max: 1440, default: 15 },
  linkGlobalMaxFailures: { label: 'ผิดรวมทั้งร้านก่อนล็อก (ครั้ง)', min: 10, max: 200, default: 30 },
} as const

export const LINE_ABUSE_NUMBER_KEYS = ['interactionMaxPerMinute', 'interactionDuplicateSeconds', 'inquiryMaxPerWindow', 'inquiryWindowMinutes', 'registerCooldownMinutes', 'ownerNoticeCooldownMinutes', 'abuseStrikeLimit', 'abuseWindowMinutes', 'abuseSuspendMinutes'] as const

export type LineNumberOptionKey = keyof typeof LINE_NUMBER_OPTIONS

/** Number options shown on the LINE schedule screen (the link limits stay at their defaults). */
export const LINE_SCHEDULE_NUMBER_KEYS: readonly LineNumberOptionKey[] = ['reminderHour', 'acceptTimeoutMinutes', 'linkInviteTtlHours']

/** Who an invite link is for. */
/** STAFF = an app member, TEAM = a staff member of the shop's list (no app account, owner 2026-11-29) */
export type LineInviteKind = 'STAFF' | 'TEAM' | 'CUSTOMER'

/** The same check as the database (_line_alert_prefs_check): known keys, on/off, lead time / repeat where the rule has one. */
export function validLineAlertPrefs(alerts: unknown): alerts is LineAlertPrefs {
  if (typeof alerts !== 'object' || alerts === null || Array.isArray(alerts)) return false
  return Object.entries(alerts).every(([key, v]) => {
    if (!(LINE_ALERT_KEYS as readonly string[]).includes(key) || typeof v !== 'object' || v === null || Array.isArray(v)) return false
    const fields = LINE_REMINDER_RULES.find((r) => r.key === key)?.fields ?? []
    return Object.entries(v).every(([f, x]) => {
      if (f === 'enabled') return typeof x === 'boolean'
      const field = fields.find((ff) => ff.key === f && f !== 'daysBefore')
      return !!field && typeof x === 'number' && Number.isInteger(x) && x >= field.min && x <= field.max
    })
  })
}
