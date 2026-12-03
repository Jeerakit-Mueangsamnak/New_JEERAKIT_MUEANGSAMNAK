'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ToggleLeft, ToggleRight } from 'lucide-react'
import { ActionButton, TABLE_TOOLBAR_CLASSES } from '@/components/common/ActionButton'
import { CustomSelect } from '@/components/common/CustomSelect'
import { useConfirm } from '@/components/common/ConfirmDialogProvider'
import { useToast } from '@/components/common/Toast'
import { listLineAlertPeople, saveLineAlertPrefs, type LineAlertPerson } from '@/app/actions/line'
import {
  LINE_ALERT_KEYS,
  LINE_ALERT_SECTIONS,
  LINE_REMINDER_RULES,
  type LineAlertGroup,
  type LineAlertKey,
  type LineAlertPrefs,
  type LineReminderRuleKey,
  type LineReminderRuleSetting,
} from '@/lib/line/config'
import { renderTemplate } from '@/lib/line/templates'
import { useSystemSettings } from '@/lib/contexts/SystemSettingsContext'
import { CardSaveButtons } from '@/features/settings/components/SettingsCards'
import { LineChatPreview } from '@/features/settings/components/LineChatPreview'
import { LineEditorLayout, LineListEmpty, LineListGroup, LineSettingListItem } from '@/features/settings/components/LineEditorLayout'
import { LineRuleFields } from '@/features/settings/components/LineSchedulePanel'
import { SettingsRow, SettingsRowsCard, SettingsSwitch } from '@/features/settings/components/SettingsRows'
import { SETTINGS_HELPER } from '@/features/settings/components/settings-ui'
import { useLeaveGuard } from '@/features/settings/hooks/useLeaveGuard'

/**
 * การแจ้งเตือน › พนักงานในระบบ / พนักงานนอกระบบ / เจ้าของ (owner 2026-12-02, migrations 20261202120000 + 20261202140000): pick one linked person,
 * switch each LINE notice on or off for that person (due dates with their own lead time / repeat), เปิดทั้งหมด /
 * ปิดทั้งหมด, คัดลอกจากคนอื่น, then บันทึก. A person nobody set up gets nothing (only the jobs sent to them).
 */

/** Sample line per notice, for the chat preview only (never real data). */
const SAMPLE: Record<LineAlertKey, string> = {
  RENTAL_DUE_SOON: 'บิล BR-0142 คุณสมหญิง · กำหนดคืน 12 ต.ค. 2569 10:00 · ยอดค้าง 1,500 บาท',
  RENTAL_DUE_TODAY: 'บิล BR-0142 คุณสมหญิง · กำหนดคืน 12 ต.ค. 2569 10:00 · ยอดค้าง 0 บาท',
  RENTAL_OVERDUE: 'บิล BR-0131 คุณวิภา · กำหนดคืน 10 ต.ค. 2569 10:00 · ยอดค้าง 800 บาท',
  PAYMENT_DUE: 'บิล BR-0127 คุณกานดา · ครบกำหนดชำระ 12 ต.ค. 2569 · ยอดค้าง 2,300 บาท',
  APPOINTMENT_DUE: 'ส่งชุดโต๊ะ คุณกานดา · 12 ต.ค. 2569 10:00',
  DELIVERY_DUE: 'ถึงวันส่งของ: BR-0139 · กำหนดส่ง 2569-10-12 10:00 · 3 รายการ',
  LINE_PAY_TAP: 'สมหญิง ใจดี · บิล BR-0142 · ยอดค้าง 1,500.00 บาท',
  LINE_SLIP: 'สมหญิง ใจดี · บิล BR-0142 · ยอด 1,500.00 บาท',
  LINE_RETURN_REQUEST: 'สมหญิง ใจดี · บิล BR-0142',
  LINE_REGISTER_PENDING: 'ชื่อที่แจ้ง สมชาย ใจดี · LINE Somchai',
  LINE_FRIEND_NEW: 'ชื่อโปรไฟล์ Somchai · ยังไม่ได้ยืนยันว่าเป็นใคร',
  LINE_IMAGE: 'สมชาย ใจดี · ยังไม่ได้ผูกเป็นลูกค้า',
  LINE_APPOINT: 'สมชาย ใจดี · พรุ่งนี้ 10 โมง ซอยสุขใจ 3 0812345678',
  JOB_STEP: 'ถึงหน้างานแล้ว: ส่งชุดโต๊ะ · พนักงาน ชาย กด "ถึงหน้างานแล้ว" ทาง LINE',
  JOB_ACCEPT_LATE: 'พนักงานยังไม่รับงาน: ส่งชุดโต๊ะ · พนักงาน ชาย',
  LOW_STOCK: 'สินค้าใกล้หมด: FM-040 แบบคาน 40x1.00 · คงเหลือ 2 (จุดเตือน 5)',
}

const isRule = (key: LineAlertKey): key is LineReminderRuleKey => LINE_REMINDER_RULES.some((r) => r.key === key)

/** Equal switches (a missing key = off; lead / repeat count only while on). */
function samePrefs(a: LineAlertPrefs, b: LineAlertPrefs): boolean {
  return LINE_ALERT_KEYS.every((k) => {
    const x = a[k] ?? {}
    const y = b[k] ?? {}
    if ((x.enabled === true) !== (y.enabled === true)) return false
    return x.enabled !== true || (x.leadMinutes === y.leadMinutes && x.repeatDays === y.repeatDays)
  })
}

export function LineStaffAlertsPanel({ group }: { group: LineAlertGroup }) {
  const { showToast } = useToast()
  const confirm = useConfirm()
  const { settings, saveSection } = useSystemSettings()
  const [switchSaving, setSwitchSaving] = useState(false)
  const [people, setPeople] = useState<LineAlertPerson[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [personId, setPersonId] = useState('')
  const [draft, setDraft] = useState<LineAlertPrefs>({})
  const [saving, setSaving] = useState(false)
  const [picked, setPicked] = useState<string>(group === 'OWNERS' ? 'OWNER_MAIN' : group === 'STAFF' ? 'TASKS' : LINE_ALERT_KEYS[0])

  const personRef = useRef(personId)
  personRef.current = personId
  const person = people?.find((p) => p.id === personId) ?? null
  const dirty = !!person && !samePrefs(draft, person.alerts)
  useLeaveGuard(dirty)

  const load = useCallback(async () => {
    setLoadError(null)
    const r = await listLineAlertPeople(group)
    if (!r.success || !r.data) {
      setLoadError(r.error ?? 'โหลดรายชื่อไม่สำเร็จ')
      return
    }
    const list = r.data
    const keep = list.find((p) => p.id === personRef.current) ?? list[0]
    setPeople(list)
    setPersonId(keep?.id ?? '')
    setDraft(keep ? { ...keep.alerts } : {})
  }, [group])
  useEffect(() => {
    void load()
  }, [load])

  const pick = async (id: string) => {
    if (id === personId) return
    if (dirty && !(await confirm({ title: 'ยังไม่ได้บันทึก', message: `ทิ้งการแก้ไขของ ${person?.name ?? ''} แล้วเปิดคนใหม่`, confirmLabel: 'ทิ้งการแก้ไข', danger: true }))) return
    const next = people?.find((p) => p.id === id)
    setPersonId(id)
    setDraft(next ? { ...next.alerts } : {})
  }

  const setRule = (key: LineAlertKey, patch: Partial<LineReminderRuleSetting>) =>
    setDraft((d) => {
      const rule: LineReminderRuleSetting = { ...(d[key] ?? {}), ...patch }
      delete rule.daysBefore
      return { ...d, [key]: rule }
    })
  const setAll = (on: boolean) =>
    setDraft((d) => Object.fromEntries(LINE_ALERT_KEYS.map((k) => [k, { ...(d[k] ?? {}), enabled: on }])) as LineAlertPrefs)
  const copyFrom = (id: string) => {
    const from = people?.find((p) => p.id === id)
    if (!from) return
    setDraft({ ...from.alerts })
    showToast('คัดลอกแล้ว', `ใช้การตั้งค่าของ ${from.name} กดบันทึกเพื่อใช้กับ ${person?.name ?? ''}`, 'SUCCESS')
  }

  const save = async () => {
    if (!person) return
    setSaving(true)
    try {
      const r = await saveLineAlertPrefs(group, person.id, draft)
      if (!r.success || !r.data) {
        showToast('บันทึกไม่สำเร็จ', r.error ?? 'เกิดข้อผิดพลาด', 'ERROR')
        return
      }
      const saved = r.data
      setPeople((list) => list?.map((p) => (p.id === person.id ? { ...p, alerts: saved } : p)) ?? list)
      setDraft({ ...saved })
      showToast('บันทึกแล้ว', `บันทึกการแจ้งเตือนของ ${person.name} เรียบร้อย`, 'SUCCESS')
    } finally {
      setSaving(false)
    }
  }

  /** แจ้งเตือนเจ้าของ: the main switch and the chat commands are shop settings, saved at once (like the switches on สมาชิก). */
  const ownerOn = (settings.line.other.ownerAlerts as { enabled?: boolean } | undefined)?.enabled !== false
  const setOther = async (key: 'ownerAlerts' | 'ownerCommands', value: unknown, label: string) => {
    setSwitchSaving(true)
    try {
      await saveSection('line', { ...settings, line: { ...settings.line, other: { ...settings.line.other, [key]: value } } })
      showToast('บันทึกแล้ว', label, 'SUCCESS')
    } catch (err: unknown) {
      showToast('บันทึกไม่สำเร็จ', err instanceof Error ? err.message : 'เกิดข้อผิดพลาด', 'ERROR')
    } finally {
      setSwitchSaving(false)
    }
  }
  const options = useMemo(
    () => (people ?? []).map((p) => ({ value: p.id, label: p.name, sublabel: [p.code, p.line_name ? `LINE ${p.line_name}` : ''].filter(Boolean).join(' · ') })),
    [people],
  )
  const shopName = settings.business.businessName.trim() || 'ร้านของคุณ'
  const items = LINE_ALERT_SECTIONS.flatMap((s) => s.items)
  const labelOf = (key: LineAlertKey) => {
    const it = items.find((i) => i.key === key)
    return (group === 'STAFF' && it?.staffLabel) || it?.label || ''
  }
  // the setting picked on the left: a notice, or (owner) the two shop switches, or (staff of the list) the jobs row
  const pickedAlert = (items.some((i) => i.key === picked) ? picked : null) as LineAlertKey | null
  const onOff = (on: boolean) => ({ status: on ? 'เปิด' : 'ปิด', on })

  const list = (() => {
    if (loadError)
      return (
        <li className="px-2.5 py-6 flex flex-col items-center gap-2 text-xs text-red-600 dark:text-red-400">
          <span>{loadError}</span>
          <ActionButton variant="neutral" onClick={() => void load()}>
            ลองใหม่
          </ActionButton>
        </li>
      )
    if (!people) return <LineListEmpty text="กำลังโหลด…" />
    if (!person)
      return <LineListEmpty text={group === 'MEMBERS' ? 'ยังไม่มีพนักงานในระบบที่ผูก LINE' : group === 'STAFF' ? 'ยังไม่มีพนักงานนอกระบบที่ผูก LINE' : 'ยังไม่มีเจ้าของที่ผูก LINE'} />
    return (
      <>
        {group === 'OWNERS' && (
          <>
            <LineListGroup title="แจ้งเตือนเจ้าของทาง LINE" />
            <LineSettingListItem title="รับแจ้งเตือนทาง LINE" {...onOff(ownerOn)} active={picked === 'OWNER_MAIN'} onSelect={() => setPicked('OWNER_MAIN')} />
            <LineSettingListItem
              title="เจ้าของพิมพ์สั่งในแชต LINE"
              {...onOff(settings.line.other.ownerCommands === true)}
              active={picked === 'OWNER_COMMANDS'}
              onSelect={() => setPicked('OWNER_COMMANDS')}
            />
          </>
        )}
        {group === 'STAFF' && (
          <>
            <LineListGroup title="งาน" />
            <LineSettingListItem title="งานที่สั่งให้" status="ได้รับเสมอ" on active={picked === 'TASKS'} onSelect={() => setPicked('TASKS')} />
          </>
        )}
        {LINE_ALERT_SECTIONS.map((section) => (
          <li key={section.title}>
            <ul className="flex flex-col gap-1">
              <LineListGroup title={section.title} />
              {section.items.map((it) => (
                <LineSettingListItem
                  key={it.key}
                  title={labelOf(it.key)}
                  {...onOff(draft[it.key]?.enabled === true)}
                  active={picked === it.key}
                  onSelect={() => setPicked(it.key)}
                />
              ))}
            </ul>
          </li>
        ))}
      </>
    )
  })()

  const detail = (() => {
    if (!person) return null
    if (picked === 'OWNER_MAIN')
      return (
        <SettingsRowsCard title="รับแจ้งเตือนทาง LINE">
          <SettingsRow label="รับแจ้งเตือนทาง LINE">
            <SettingsSwitch label="รับแจ้งเตือนทาง LINE" checked={ownerOn} disabled={switchSaving} onChange={(on) => void setOther('ownerAlerts', { enabled: on }, 'รับแจ้งเตือนทาง LINE')} />
          </SettingsRow>
        </SettingsRowsCard>
      )
    if (picked === 'OWNER_COMMANDS')
      return (
        <SettingsRowsCard title="เจ้าของพิมพ์สั่งในแชต LINE">
          <SettingsRow label="เจ้าของพิมพ์สั่งในแชต LINE">
            <SettingsSwitch
              label="เจ้าของพิมพ์สั่งในแชต LINE"
              checked={settings.line.other.ownerCommands === true}
              disabled={switchSaving}
              onChange={(on) => void setOther('ownerCommands', on, 'เจ้าของพิมพ์สั่งในแชต LINE')}
            />
          </SettingsRow>
        </SettingsRowsCard>
      )
    if (picked === 'TASKS')
      return (
        <SettingsRowsCard title="งานที่สั่งให้">
          <SettingsRow label="งานที่สั่งให้">
            <span className={SETTINGS_HELPER}>ได้รับเสมอ</span>
          </SettingsRow>
        </SettingsRowsCard>
      )
    if (!pickedAlert) return null
    const s = draft[pickedAlert] ?? {}
    const on = s.enabled === true
    const label = labelOf(pickedAlert)
    return (
      <SettingsRowsCard title={label}>
        <SettingsRow label="ส่งแจ้งเตือนนี้ทาง LINE">
          <SettingsSwitch label={label} checked={on} onChange={(enabled) => setRule(pickedAlert, { enabled })} />
        </SettingsRow>
        {isRule(pickedAlert) && (
          <SettingsRow label="ตั้งเวลา">
            <LineRuleFields idPrefix={`line-alert-${pickedAlert}`} ruleKey={pickedAlert} setting={s} disabled={!on} onChange={(patch) => setRule(pickedAlert, patch)} />
          </SettingsRow>
        )}
      </SettingsRowsCard>
    )
  })()

  const preview =
    person && pickedAlert ? (
      <LineChatPreview
        shopName={shopName}
        caption={
          <>
            <b className="text-slate-800 dark:text-slate-200">{`${person.name} จะเห็นแบบนี้`}</b> เมื่อมีแจ้งเตือน &quot;{labelOf(pickedAlert)}&quot;
          </>
        }
        bubbles={[
          draft[pickedAlert]?.enabled === true
            ? { from: 'shop', text: renderTemplate('STAFF_NOTICE', { หัวข้อ: labelOf(pickedAlert), รายละเอียด: SAMPLE[pickedAlert] }, settings.line.templates) }
            : { from: 'shop', text: 'ปิดอยู่ แจ้งเตือนนี้จะไม่ส่งเข้า LINE', empty: true },
        ]}
      />
    ) : null

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className={`${TABLE_TOOLBAR_CLASSES} flex flex-wrap items-center`}>
        <CustomSelect
          value={personId}
          ariaLabel="เลือกพนักงาน"
          placeholder="เลือกพนักงาน"
          searchable
          disabled={!people || people.length === 0}
          emptyText="ไม่พบรายชื่อ"
          onChange={(v) => void pick(String(v))}
          options={options}
          className="w-64"
        />
        <ActionButton variant="neutral" icon={<ToggleRight />} disabled={!person} onClick={() => setAll(true)}>
          เปิดทั้งหมด
        </ActionButton>
        <ActionButton variant="neutral" icon={<ToggleLeft />} disabled={!person} onClick={() => setAll(false)}>
          ปิดทั้งหมด
        </ActionButton>
        <CustomSelect
          value=""
          ariaLabel="คัดลอกการตั้งค่าจาก"
          placeholder="คัดลอกจาก…"
          searchable
          disabled={!person || options.length < 2}
          emptyText="ไม่พบรายชื่อ"
          onChange={(v) => copyFrom(String(v))}
          options={options.filter((o) => o.value !== personId)}
          className="w-56"
        />
      </div>
      <LineEditorLayout
        halves
        list={list}
        listFooter={
          person && <CardSaveButtons label="บันทึกการแจ้งเตือน" dirty={dirty} saving={saving} onSave={() => void save()} onCancel={() => setDraft({ ...person.alerts })} />
        }
        preview={preview}
      >
        {detail}
      </LineEditorLayout>
    </div>
  )
}
