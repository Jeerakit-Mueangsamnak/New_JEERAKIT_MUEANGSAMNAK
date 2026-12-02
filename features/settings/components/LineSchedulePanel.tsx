'use client'

import { type Dispatch, type ReactNode, type SetStateAction } from 'react'
import { CalendarClock, Route, Timer } from 'lucide-react'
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

/**
 * LINE › ตั้งค่า › เตือนลูกค้า: customer reminder schedule, which job steps the customer
 * hears about, and the timing options. Everything is rendered from lib/line/config.ts and
 * saved in policies.line (the section draft, saved with the page's บันทึก button).
 */

interface Props {
  config: SystemConfig
  setConfig: Dispatch<SetStateAction<SystemConfig>>
}

export function LineSchedulePanel({ config, setConfig }: Props) {
  const other = config.line.other
  const stages = (other.customerStages ?? {}) as Record<string, boolean>
  const setOther = (key: string, value: unknown) =>
    setConfig((c) => {
      const next = { ...c.line.other }
      if (value === undefined) delete next[key]
      else next[key] = value
      return { ...c, line: { ...c.line, other: next } }
    })

  return (
    // Cards of rows, each setting with its controls and switch on the right (owner 2026-11-17: reference
    // "Connection logging" look). The page's save buttons stay in the LINE settings bottom bar.
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
      <LineReminderRulesCard config={config} setConfig={setConfig} policyKey="reminders" title="ตารางเตือนลูกค้าทาง LINE" />

      <div className="space-y-4 min-w-0">
        <SettingsRowsCard title="แจ้งลูกค้าเมื่อพนักงานกดขั้นตอนงาน" icon={Route}>
          {LINE_CUSTOMER_STAGES.map((st) => (
            <SettingsRow key={st.key} label={st.label}>
              <SettingsSwitch
                label={st.label}
                checked={stages[st.key] === true}
                onChange={(on) => {
                  const next = { ...stages }
                  if (on) next[st.key] = true
                  else delete next[st.key]
                  setOther('customerStages', next)
                }}
              />
            </SettingsRow>
          ))}
        </SettingsRowsCard>

        <SettingsRowsCard title="เวลา" icon={Timer}>
          {LINE_SCHEDULE_NUMBER_KEYS.map((key) => {
            const o = LINE_NUMBER_OPTIONS[key]
            const value = typeof other[key] === 'number' ? (other[key] as number) : o.default
            return (
              <SettingsRow key={key} label={<label htmlFor={`line-opt-${key}`}>{o.label}</label>}>
                <NumericInput
                  id={`line-opt-${key}`}
                  value={value}
                  min={o.min}
                  max={o.max}
                  allowDecimals={false}
                  defaultValueOnBlur={o.default}
                  onChange={(v) => setOther(key, v === '' ? undefined : Math.min(Math.max(v, o.min), o.max))}
                  className={SETTINGS_ROW_NUMBER}
                />
              </SettingsRow>
            )
          })}
        </SettingsRowsCard>
      </div>
    </div>
  )
}

/**
 * The customers' due-date rules (owner 2026-11-26): policies.line.reminders. Each rule has its switch and, when it has a due time, how long before it goes
 * (LINE_LEAD_OPTIONS: minutes, hours, days).
 */
export function LineReminderRulesCard({
  config,
  setConfig,
  policyKey,
  title,
  footer,
}: Props & { policyKey: 'reminders'; title: string; footer?: ReactNode }) {
  const reminders = (config.line.other[policyKey] ?? {}) as LineReminderSettings
  const setRule = (key: LineReminderRuleKey, patch: Partial<LineReminderRuleSetting>) =>
    setConfig((c) => {
      const current = (c.line.other[policyKey] ?? {}) as LineReminderSettings
      const rule: LineReminderRuleSetting = { ...(current[key] ?? {}), ...patch }
      // the lead time replaces the older "days before"
      if (patch.leadMinutes !== undefined) delete rule.daysBefore
      return { ...c, line: { ...c.line, other: { ...c.line.other, [policyKey]: { ...current, [key]: rule } } } }
    })

  return (
    <SettingsRowsCard title={title} icon={CalendarClock} footer={footer}>
      {LINE_REMINDER_RULES.map((rule) => {
        const s = reminders[rule.key] ?? {}
        const on = s.enabled === true
        return (
          <SettingsRow key={rule.key} label={rule.label}>
            <LineRuleFields idPrefix={`line-${policyKey}-${rule.key}`} ruleKey={rule.key} setting={s} disabled={!on} onChange={(patch) => setRule(rule.key, patch)} />
            <SettingsSwitch label={rule.label} checked={on} onChange={(enabled) => setRule(rule.key, { enabled })} />
          </SettingsRow>
        )
      })}
    </SettingsRowsCard>
  )
}

/** The lead time / repeat boxes of one due-date rule: เตือนลูกค้า and the staff pages of การแจ้งเตือน (owner 2026-12-02). */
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
