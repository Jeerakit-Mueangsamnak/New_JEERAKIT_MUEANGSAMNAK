'use client'

import { useState, type Dispatch, type SetStateAction } from 'react'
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
import { LineEditorLayout, LineListGroup, LineSettingListItem } from '@/features/settings/components/LineEditorLayout'

/**
 * การแจ้งเตือน › ลูกค้า (owner 2026-12-02): the screen in two halves, the settings by name on the left (เตือนตามกำหนด,
 * แจ้งขั้นตอนงาน, เวลา) and the one picked on the right with what the customer sees. Everything is rendered from
 * lib/line/config.ts and saved in policies.line (the section draft, saved with the page's บันทึก button).
 */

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

  const statusOf = (it: Item): { status: string; on?: boolean } => {
    if (it.kind === 'rule') return reminders[it.key]?.enabled === true ? { status: 'เปิด', on: true } : { status: 'ปิด', on: false }
    if (it.kind === 'stage') return stages[it.key] === true ? { status: 'เปิด', on: true } : { status: 'ปิด', on: false }
    return { status: String(numberOf(it.key)) }
  }

  const item = ITEMS.find((i) => i.id === pickedId) ?? ITEMS[0]
  const groups = [...new Set(ITEMS.map((i) => i.group))]

  const detail = (() => {
    if (item.kind === 'rule') {
      const s = reminders[item.key] ?? {}
      const on = s.enabled === true
      return (
        <SettingsRowsCard title={item.label}>
          <SettingsRow label="ส่งเตือนลูกค้าทาง LINE">
            <SettingsSwitch label={`ส่งเตือน ${item.label}`} checked={on} onChange={(enabled) => setRule(item.key, { enabled })} />
          </SettingsRow>
          {(LINE_REMINDER_RULES.find((r) => r.key === item.key)?.fields.length ?? 0) > 0 && (
            <SettingsRow label="ตั้งเวลา">
              <LineRuleFields idPrefix={`line-reminders-${item.key}`} ruleKey={item.key} setting={s} disabled={!on} onChange={(patch) => setRule(item.key, patch)} />
            </SettingsRow>
          )}
        </SettingsRowsCard>
      )
    }
    if (item.kind === 'stage')
      return (
        <SettingsRowsCard title={item.label}>
          <SettingsRow label="แจ้งลูกค้าทาง LINE">
            <SettingsSwitch label={`แจ้งลูกค้า ${item.label}`} checked={stages[item.key] === true} onChange={(on) => setStage(item.key, on)} />
          </SettingsRow>
        </SettingsRowsCard>
      )
    const o = LINE_NUMBER_OPTIONS[item.key]
    return (
      <SettingsRowsCard title={item.label}>
        <SettingsRow label={<label htmlFor={`line-opt-${item.key}`}>{o.label}</label>}>
          <NumericInput
            id={`line-opt-${item.key}`}
            value={numberOf(item.key)}
            min={o.min}
            max={o.max}
            allowDecimals={false}
            defaultValueOnBlur={o.default}
            onChange={(v) => setOther(item.key, v === '' ? undefined : Math.min(Math.max(v, o.min), o.max))}
            className={SETTINGS_ROW_NUMBER}
          />
        </SettingsRow>
      </SettingsRowsCard>
    )
  })()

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
    <LineEditorLayout
      halves
      list={groups.map((g) => (
        <li key={g}>
          <ul className="flex flex-col gap-1">
            <LineListGroup title={g} />
            {ITEMS.filter((i) => i.group === g).map((i) => (
              <LineSettingListItem key={i.id} title={i.label} {...statusOf(i)} active={i.id === item.id} onSelect={() => setPickedId(i.id)} />
            ))}
          </ul>
        </li>
      ))}
      preview={preview}
    >
      {detail}
    </LineEditorLayout>
  )
}

/** The lead time / repeat boxes of one due-date rule: เตือนลูกค้า and the per-person pages of การแจ้งเตือน (owner 2026-12-02). */
export function LineRuleFields({
  idPrefix,
  ruleKey,
  setting: s,
  disabled,
  onChange,
}: {
  idPrefix: string
  ruleKey: LineReminderRuleKey
  setting: LineReminderRuleSetting
  disabled: boolean
  onChange: (patch: Partial<LineReminderRuleSetting>) => void
}) {
  const rule = LINE_REMINDER_RULES.find((r) => r.key === ruleKey)
  if (!rule) return null
  return (
    <>
      {rule.fields.map((f) =>
        f.key === 'leadMinutes' ? (
          <span key={f.key} className="flex items-center gap-1">
            <label className={SETTINGS_ROW_UNIT} htmlFor={`${idPrefix}-lead`}>
              {f.label}
            </label>
            <select
              id={`${idPrefix}-lead`}
              value={ruleLeadMinutes(s)}
              disabled={disabled}
              onChange={(e) => onChange({ leadMinutes: Number(e.target.value) })}
              className={`${SETTINGS_ROW_NUMBER} w-auto px-2`}
            >
              {LINE_LEAD_OPTIONS.map((o) => (
                <option key={o.minutes} value={o.minutes}>
                  {o.label}
                </option>
              ))}
            </select>
          </span>
        ) : (
          <span key={f.key} className="flex items-center gap-1">
            <label className={SETTINGS_ROW_UNIT} htmlFor={`${idPrefix}-${f.key}`}>
              {f.label}
            </label>
            <NumericInput
              id={`${idPrefix}-${f.key}`}
              value={s[f.key] ?? f.default}
              min={f.min}
              max={f.max}
              allowDecimals={false}
              defaultValueOnBlur={f.default}
              disabled={disabled}
              onChange={(v) => onChange({ [f.key]: v === '' ? f.default : Math.min(Math.max(v, f.min), f.max) })}
              className={SETTINGS_ROW_NUMBER}
            />
          </span>
        ),
      )}
    </>
  )
}
