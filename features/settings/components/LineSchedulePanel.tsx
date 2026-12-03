'use client'

import { useState, type Dispatch, type ReactNode, type SetStateAction } from 'react'
import { CustomSelect } from '@/components/common/CustomSelect'
import { NumericInput } from '@/components/common/NumericInput'
import {
  SETTINGS_ROW_NUMBER,
  SETTINGS_ROW_UNIT,
  SettingsRow,
  SettingsRowsCard,
  SettingsSwitch,
} from '@/features/settings/components/SettingsRows'
import type { SystemConfig } from '@/features/settings/services/settings-storage'
import {
  LINE_CUSTOMER_STAGES,
  LINE_LEAD_OPTIONS,
  LINE_NUMBER_OPTIONS,
  LINE_REMINDER_RULES,
  LINE_SCHEDULE_NUMBER_KEYS,
  type LineReminderRuleKey,
  type LineReminderRuleSetting,
  type LineReminderSettings,
  ruleLeadMinutes,
} from '@/lib/line/config'
import { renderTemplate } from '@/lib/line/templates'
import { LineChatPreview } from '@/features/settings/components/LineChatPreview'
import { LineEditorLayout } from '@/features/settings/components/LineEditorLayout'

/**
 * การแจ้งเตือน › ลูกค้า (owner 2026-12-02, rows 2026-12-04): the screen in two halves, every setting in its own row on the
 * left (เตือนตามกำหนด, แจ้งขั้นตอนงาน, เวลา: switch and time boxes in the row) and what the customer sees for the row tapped on the right. Everything is rendered from
 * lib/line/config.ts and saved in policies.line (the section draft, saved with the page's บันทึก button).
 */

/** A dropdown in a settings row: the height of the row's number box. */
const ROW_SELECT_BUTTON = 'h-7 px-2 py-0 rounded-lg'
/** Every whole number from min to max, for a dropdown. */
const numberChoices = (min: number, max: number) => Array.from({ length: max - min + 1 }, (_, i) => ({ value: min + i, label: String(min + i) }))

interface Props {
  config: SystemConfig
  setConfig: Dispatch<SetStateAction<SystemConfig>>
}

type Item =
  | { id: string; group: string; kind: 'rule'; key: LineReminderRuleKey; label: string }
  | { id: string; group: string; kind: 'stage'; key: string; label: string }
  | { id: string; group: string; kind: 'number'; key: (typeof LINE_SCHEDULE_NUMBER_KEYS)[number]; label: string }

const ITEMS: readonly Item[] = [
  ...LINE_REMINDER_RULES.map((r): Item => ({ id: `rule:${r.key}`, group: 'เตือนลูกค้าตามกำหนด', kind: 'rule', key: r.key, label: r.label })),
  ...LINE_CUSTOMER_STAGES.map((s): Item => ({ id: `stage:${s.key}`, group: 'แจ้งลูกค้าเมื่อพนักงานกดขั้นตอนงาน', kind: 'stage', key: s.key, label: s.label })),
  ...LINE_SCHEDULE_NUMBER_KEYS.map((k): Item => ({ id: `number:${k}`, group: 'เวลา', kind: 'number', key: k, label: LINE_NUMBER_OPTIONS[k].label })),
]

/** Sample values for the preview only (never real data). */
const SAMPLE = {
  ชื่อลูกค้า: 'สมหญิง ใจดี',
  เลขบิล: 'BR-0142',
  วันคืน: '12 ต.ค. 2569 10:00',
  วันครบ: '12 ต.ค. 2569',
  วันนัด: '12 ต.ค. 2569 10:00',
  ยอดค้าง: '1,500',
  เรื่อง: 'ส่งชุดโต๊ะ',
  ผู้สั่ง: 'เจ้าของร้าน',
}

export function LineSchedulePanel({ config, setConfig }: Props) {
  const [pickedId, setPickedId] = useState(ITEMS[0].id)
  const other = config.line.other
  const reminders = (other.reminders ?? {}) as LineReminderSettings
  const stages = (other.customerStages ?? {}) as Record<string, boolean>
  const shopName = config.business.businessName.trim() || 'ร้านของคุณ'

  const setOther = (key: string, value: unknown) =>
    setConfig((c) => {
      const next = { ...c.line.other }
      if (value === undefined) delete next[key]
      else next[key] = value
      return { ...c, line: { ...c.line, other: next } }
    })
  const setRule = (key: LineReminderRuleKey, patch: Partial<LineReminderRuleSetting>) =>
    setConfig((c) => {
      const current = (c.line.other.reminders ?? {}) as LineReminderSettings
      const rule: LineReminderRuleSetting = { ...(current[key] ?? {}), ...patch }
      // the lead time replaces the older "days before"
      if (patch.leadMinutes !== undefined) delete rule.daysBefore
      return { ...c, line: { ...c.line, other: { ...c.line.other, reminders: { ...current, [key]: rule } } } }
    })
  const setStage = (key: string, on: boolean) => {
    const next = { ...stages }
    if (on) next[key] = true
    else delete next[key]
    setOther('customerStages', next)
  }
  const numberOf = (key: Item['key']) => {
    const o = LINE_NUMBER_OPTIONS[key as (typeof LINE_SCHEDULE_NUMBER_KEYS)[number]]
    return typeof other[key] === 'number' ? (other[key] as number) : o.default
  }

  const item = ITEMS.find((i) => i.id === pickedId) ?? ITEMS[0]
  const groups = [...new Set(ITEMS.map((i) => i.group))]

  /** One setting on one line (owner 2026-12-04): name, then its time boxes and its switch / number; a tap shows it on the right. */
  const row = (it: Item) => {
    let control: ReactNode
    let fields: ReactNode = null
    if (it.kind === 'rule') {
      const s = reminders[it.key] ?? {}
      const on = s.enabled === true
      control = <SettingsSwitch label={`ส่งเตือน ${it.label}`} checked={on} onChange={(enabled) => setRule(it.key, { enabled })} />
      if ((LINE_REMINDER_RULES.find((r) => r.key === it.key)?.fields.length ?? 0) > 0)
        fields = <LineRuleFields ruleKey={it.key} setting={s} disabled={!on} onChange={(patch) => setRule(it.key, patch)} />
    } else if (it.kind === 'stage') {
      control = <SettingsSwitch label={`แจ้งลูกค้า ${it.label}`} checked={stages[it.key] === true} onChange={(on) => setStage(it.key, on)} />
    } else {
      const o = LINE_NUMBER_OPTIONS[it.key]
      // a short range is picked from the system dropdown (owner 2026-12-04); a long one is typed
      control =
        o.max - o.min <= 30 ? (
          <CustomSelect
            value={numberOf(it.key)}
            ariaLabel={o.label}
            onChange={(v) => setOther(it.key, Number(v))}
            options={numberChoices(o.min, o.max)}
            buttonClassName={ROW_SELECT_BUTTON}
            className="w-16"
          />
        ) : (
          <NumericInput
            id={`line-opt-${it.key}`}
            aria-label={o.label}
            value={numberOf(it.key)}
            min={o.min}
            max={o.max}
            allowDecimals={false}
            defaultValueOnBlur={o.default}
            onChange={(v) => setOther(it.key, v === '' ? undefined : Math.min(Math.max(v, o.min), o.max))}
            className={SETTINGS_ROW_NUMBER}
          />
        )
    }
    return (
      <div key={it.id} data-line-schedule-row={it.id} onClick={() => setPickedId(it.id)} onFocusCapture={() => setPickedId(it.id)} className="cursor-pointer">
        <SettingsRow label={it.label} active={it.id === item.id}>
          {fields}
          {control}
        </SettingsRow>
      </div>
    )
  }

  const preview = (() => {
    if (item.kind === 'number') return null
    const template = item.kind === 'rule' ? LINE_REMINDER_RULES.find((r) => r.key === item.key)?.template : 'CUSTOMER_JOB_STEP'
    const on = item.kind === 'rule' ? reminders[item.key]?.enabled === true : stages[item.key] === true
    if (!template) return null
    return (
      <LineChatPreview
        shopName={shopName}
        caption={<b className="text-slate-800 dark:text-slate-200">ลูกค้าจะเห็นแบบนี้</b>}
        bubbles={[
          on
            ? { from: 'shop', text: renderTemplate(template, { ...SAMPLE, ชื่อร้าน: shopName, ขั้นตอน: item.label }, config.line.templates) }
            : { from: 'shop', text: 'ปิดอยู่ ระบบไม่ส่งข้อความนี้', empty: true },
        ]}
      />
    )
  })()

  return (
    <LineEditorLayout pair preview={preview}>
      {groups.map((g) => (
        <SettingsRowsCard key={g} title={g}>
          {ITEMS.filter((i) => i.group === g).map(row)}
        </SettingsRowsCard>
      ))}
    </LineEditorLayout>
  )
}

/** The lead time / repeat boxes of one due-date rule: เตือนลูกค้า and the per-person pages of การแจ้งเตือน (owner 2026-12-02). */
export function LineRuleFields({
  ruleKey,
  setting: s,
  disabled,
  onChange,
}: {
  ruleKey: LineReminderRuleKey
  setting: LineReminderRuleSetting
  disabled: boolean
  onChange: (patch: Partial<LineReminderRuleSetting>) => void
}) {
  const rule = LINE_REMINDER_RULES.find((r) => r.key === ruleKey)
  if (!rule) return null
  // the system dropdown for every number here (owner 2026-12-04: no up/down buttons); the choices are the rule's own values
  return (
    <>
      {rule.fields.map((f) => (
        <span key={f.key} className="flex items-center gap-1">
          <span className={SETTINGS_ROW_UNIT}>{f.label}</span>
          {f.key === 'leadMinutes' ? (
            <CustomSelect
              value={ruleLeadMinutes(s)}
              ariaLabel={f.label}
              disabled={disabled}
              onChange={(v) => onChange({ leadMinutes: Number(v) })}
              options={LINE_LEAD_OPTIONS.map((o) => ({ value: o.minutes, label: o.label }))}
              buttonClassName={ROW_SELECT_BUTTON}
              className="w-24"
            />
          ) : (
            <CustomSelect
              value={s[f.key] ?? f.default}
              ariaLabel={f.label}
              disabled={disabled}
              onChange={(v) => onChange({ [f.key]: Number(v) })}
              options={numberChoices(f.min, f.max)}
              buttonClassName={ROW_SELECT_BUTTON}
              className="w-16"
            />
          )}
        </span>
      ))}
    </>
  )
}
