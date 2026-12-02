'use client'

import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { LayoutGrid, Pencil } from 'lucide-react'
import { ActionButton, TABLE_TOOLBAR_CLASSES } from '@/components/common/ActionButton'
import { useToast } from '@/components/common/Toast'
import { useConfirm } from '@/components/common/ConfirmDialogProvider'
import { getRichMenuStatus, publishRichMenu, unpublishRichMenu, type RichMenuInfo } from '@/app/actions/line'
import { PILL_TONE, thaiDateTime } from '@/features/settings/components/line/line-people-model'
import { SettingsRowsCard } from '@/features/settings/components/SettingsRows'
import { LineEditorLayout, LineListEmpty, LineSettingListItem } from '@/features/settings/components/LineEditorLayout'
import { LineRichMenuEditor } from '@/features/settings/components/line/LineRichMenuEditor'

/**
 * ตั้งค่า › เมนู LINE (OWNER): the chat menus (general, customer, staff, owner) listed on the left; the one picked shows its
 * picture, its buttons and whether it is published on the right (owner 2026-12-02); แก้ไขเมนู changes the text and picture
 * of each cell (owner 2026-12-03, LineRichMenuEditor).
 * Nothing is published by looking, and not at all while the server is in the trial mode. Publishing creates the menu at
 * LINE; people see it once their kind matches (anyone who added the OA: the default menu; a confirmed customer / staff /
 * owner: their own). The buttons are the ones whose function exists (the list is in lib/line/rich-menu.labels.json).
 */
const AUDIENCE: Record<string, string> = {
  GENERAL: 'ทุกคนที่เพิ่มเพื่อน (เมนูเริ่มต้นของ LINE)',
  CUSTOMER: 'ลูกค้าที่ร้านอนุมัติและผูกบัญชีแล้ว',
  STAFF: 'พนักงานที่ผูกบัญชีแล้ว',
  OWNER: 'เจ้าของร้านที่ผูกบัญชีแล้ว',
}

export function LineRichMenuSettings({ tabs }: { tabs: ReactNode }) {
  const { showToast } = useToast()
  const confirm = useConfirm()
  const [menus, setMenus] = useState<RichMenuInfo[] | null>(null)
  const [mode, setMode] = useState<'mock' | 'live'>('mock')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [pickedKind, setPickedKind] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)

  const load = useCallback(async () => {
    const r = await getRichMenuStatus()
    if (!r.success || !r.data) return setError(r.error || 'โหลดเมนูไม่สำเร็จ')
    setError(null)
    setMenus(r.data.menus)
    setMode(r.data.mode)
  }, [])
  useEffect(() => {
    void load()
  }, [load])

  const publish = async (m: RichMenuInfo) => {
    const ok = await confirm({
      title: `เผยแพร่เมนู "${m.label}"`,
      message: m.published_at ? 'เมนูเดิมจะถูกแทนที่ด้วยเมนูใหม่ใน LINE ทันที' : 'เมนูนี้จะขึ้นให้คนในกลุ่มนี้เห็นในแชต LINE จริงทันที',
      confirmLabel: 'เผยแพร่',
    })
    if (!ok) return
    setBusy(m.kind)
    try {
      const r = await publishRichMenu(m.kind)
      if (!r.success) return showToast('เผยแพร่ไม่สำเร็จ', r.error, 'ERROR')
      showToast('เผยแพร่เมนูแล้ว', m.label, 'SUCCESS')
      await load()
    } finally {
      setBusy(null)
    }
  }

  const unpublish = async (m: RichMenuInfo) => {
    const ok = await confirm({ title: `ยกเลิกเผยแพร่เมนู "${m.label}"`, message: 'เมนูนี้จะหายจากแชต LINE ของคนกลุ่มนี้', confirmLabel: 'ยกเลิกเผยแพร่', danger: true })
    if (!ok) return
    setBusy(m.kind)
    try {
      const r = await unpublishRichMenu(m.kind)
      if (!r.success) return showToast('ยกเลิกไม่สำเร็จ', r.error, 'ERROR')
      showToast('ยกเลิกเผยแพร่แล้ว', m.label, 'SUCCESS')
      await load()
    } finally {
      setBusy(null)
    }
  }

  const picked = menus?.find((m) => m.kind === pickedKind) ?? menus?.[0] ?? null
  // edited after the last เผยแพร่: LINE still shows the older menu
  const editedSincePublish = (m: RichMenuInfo) => Boolean(m.design && (!m.published_at || m.design.updated_at > m.published_at))

  // the screen in two halves (owner 2026-12-02): the menus by name on the left, the one picked on the right
  return (
    <div className="flex-1 min-h-0 flex flex-col" data-testid="line-rich-menus">
      {tabs && <div className={`${TABLE_TOOLBAR_CLASSES} flex items-center`}>{tabs}</div>}
      <LineEditorLayout
        halves
        list={
          !menus ? (
            <LineListEmpty text={error ?? 'กำลังโหลด…'} />
          ) : (
            menus.map((m) => (
              <LineSettingListItem
                key={m.kind}
                title={`เมนู${m.label}`}
                status={editedSincePublish(m) ? 'แก้ไขแล้ว' : m.published_at ? 'เผยแพร่แล้ว' : 'ยังไม่เผยแพร่'}
                on={Boolean(m.published_at) && !editedSincePublish(m)}
                active={picked?.kind === m.kind}
                onSelect={() => {
                  setPickedKind(m.kind)
                  setEditing(false)
                }}
              />
            ))
          )
        }
        preview={null}
      >
        {mode === 'mock' && (
          <p className="rounded-lg px-3 py-2 bg-amber-50 dark:bg-amber-950/40 text-[11px] text-amber-900 dark:text-amber-200" data-testid="line-menu-mock">
            เซิร์ฟเวอร์อยู่ในโหมดทดลอง ดูตัวอย่างได้ แต่ยังเผยแพร่เมนูจริงไม่ได้
          </p>
        )}
        {error && menus && <p className="rounded-lg px-3 py-2 bg-amber-50 dark:bg-amber-950/40 text-[11px] text-amber-800 dark:text-amber-200">{error}</p>}
        {picked && editing && <LineRichMenuEditor key={picked.kind} menu={picked} onSaved={load} onClose={() => setEditing(false)} />}
        {picked && !editing && (
          <SettingsRowsCard title={`เมนู${picked.label}`} icon={LayoutGrid}>
            <div className="p-3 grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-3">
              {/* eslint-disable-next-line @next/next/no-img-element -- a picture of the shop's own file in /public */}
              <img src={picked.image} alt={`ตัวอย่างเมนู ${picked.label}`} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white" />
              <div className="space-y-2 text-xs text-slate-900 dark:text-slate-100">
                <p className="text-slate-700 dark:text-slate-300">{AUDIENCE[picked.kind]}</p>
                <p>
                  ปุ่ม: <b>{picked.items.join(' · ')}</b>
                </p>
                <p className="tabular-nums">
                  คนที่ควรเห็นเมนูนี้ {picked.people} คน · LINE แสดงให้แล้ว {picked.on_menu} คน
                </p>
                <p>
                  <span className={`inline-flex items-center h-5 px-2 rounded-full text-[10px] font-bold ${picked.published_at ? PILL_TONE.emerald : PILL_TONE.slate}`}>
                    {picked.published_at ? `เผยแพร่แล้ว ${thaiDateTime(picked.published_at)}` : 'ยังไม่ได้เผยแพร่'}
                  </span>
                  {editedSincePublish(picked) && (
                    <span className={`ml-1 inline-flex items-center h-5 px-2 rounded-full text-[10px] font-bold ${PILL_TONE.amber}`}>แก้ไขแล้ว ยังไม่เผยแพร่</span>
                  )}
                </p>
                <div className="flex flex-wrap gap-2">
                  <ActionButton variant="info" icon={<Pencil />} disabled={busy !== null} onClick={() => setEditing(true)}>
                    แก้ไขเมนู
                  </ActionButton>
                  <ActionButton variant="primary" disabled={busy !== null || mode !== 'live'} onClick={() => void publish(picked)}>
                    {picked.published_at ? 'เผยแพร่ใหม่' : 'เผยแพร่เมนูนี้'}
                  </ActionButton>
                  {picked.published_at && (
                    <ActionButton variant="danger" disabled={busy !== null || mode !== 'live'} onClick={() => void unpublish(picked)}>
                      ยกเลิกเผยแพร่
                    </ActionButton>
                  )}
                </div>
              </div>
            </div>
          </SettingsRowsCard>
        )}
      </LineEditorLayout>
    </div>
  )
}
