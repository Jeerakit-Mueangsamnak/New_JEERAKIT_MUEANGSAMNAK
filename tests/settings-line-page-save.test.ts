import { describe, expect, it } from 'vitest'
import { DEFAULT_SYSTEM_CONFIG, type SystemConfig } from '@/features/settings/services/settings-storage'
import {
  applyLinePartSaved,
  isLinePartDirty,
  isSectionDirty,
  resetLinePart,
  withLinePart,
  withLinePartOnLatest,
  type SectionState,
} from '@/features/settings/utils/section-drafts'

// Owner 2026-11-06: "บันทึกการตั้งค่า" saves only the page that is open — page by page.
// คนใน LINE › ตั้งค่า LINE has sub-pages; each one is saved on its own.
const saved: SystemConfig = { ...DEFAULT_SYSTEM_CONFIG, line: { notify: {}, friend: {}, catalog: {}, register: {}, templates: {}, templateCards: {}, slipCheck: {}, other: {} } }

function editBoth(): SectionState {
  const draft: SystemConfig = {
    ...saved,
    line: { ...saved.line, notify: { RENTAL_OVERDUE: true }, templates: { STAFF_NOTICE: 'ข้อความใหม่ {หัวข้อ}' } },
  }
  return { base: saved, draft, conflict: false }
}

describe('ตั้งค่า LINE: บันทึกหน้าต่อหน้า', () => {
  it('each sub-page knows only its own changes', () => {
    const st = editBoth()
    expect(isLinePartDirty(st, 'notify')).toBe(true)
    expect(isLinePartDirty(st, 'templates')).toBe(true)
    expect(isLinePartDirty(st, 'other')).toBe(false)
  })

  it('saving แจ้งเตือนพนักงาน sends only that sub-page; ข้อความ keeps its unsaved change', () => {
    const st = editBoth()
    const sent = withLinePart(st.base, st.draft, 'notify')
    expect(sent.line.notify).toEqual({ RENTAL_OVERDUE: true })
    expect(sent.line.templates).toEqual({})

    // the server answers with what it saved
    const after = applyLinePartSaved(st, 'notify', sent)
    expect(isLinePartDirty(after, 'notify')).toBe(false)
    expect(isLinePartDirty(after, 'templates')).toBe(true)
    expect(after.draft.line.templates).toEqual({ STAFF_NOTICE: 'ข้อความใหม่ {หัวข้อ}' })
    // the page still warns before leaving: one sub-page is not saved yet
    expect(isSectionDirty(after, 'line')).toBe(true)
  })

  it('คืนค่าที่บันทึกไว้ on one sub-page leaves the other sub-page alone', () => {
    const after = resetLinePart(editBoth(), 'templates', saved)
    expect(isLinePartDirty(after, 'templates')).toBe(false)
    expect(isLinePartDirty(after, 'notify')).toBe(true)
  })

  it('a page saved after a สมาชิก switch keeps that switch: only the keys changed on the page are sent from it', () => {
    // the page was opened, then its lead time was changed but not saved yet
    const base: SystemConfig = { ...saved, line: { ...saved.line, other: { reminderHour: 9, staffReminders: { PAYMENT_DUE: { enabled: true } } } } }
    const draft: SystemConfig = { ...base, line: { ...base.line, other: { ...base.line.other, reminderHour: 10 } } }
    // meanwhile สมาชิก turned the customer reminders off (saved at once)
    const latest: SystemConfig = { ...base, line: { ...base.line, other: { ...base.line.other, customerAlerts: { enabled: false } } } }
    const sent = withLinePartOnLatest(latest, { base, draft, conflict: false }, 'other')
    expect(sent.line.other).toEqual({ reminderHour: 10, staffReminders: { PAYMENT_DUE: { enabled: true } }, customerAlerts: { enabled: false } })
    // a key removed on the page goes; the other parts come from the latest settings, not the old page
    const removed: SystemConfig = { ...base, line: { ...base.line, other: { reminderHour: 9 } } }
    expect(withLinePartOnLatest(latest, { base, draft: removed, conflict: false }, ['notify', 'other']).line).toEqual({
      ...latest.line,
      other: { reminderHour: 9, customerAlerts: { enabled: false } },
    })
  })
})
