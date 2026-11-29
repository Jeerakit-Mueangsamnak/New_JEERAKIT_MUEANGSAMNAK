'use client'
import { ActionButton, TABLE_TOOLBAR_CLASSES } from '@/components/common/ActionButton'

/**
 * LINE › สมาชิก · พนักงาน › รายชื่อพนักงาน (OWNER, owner 2026-11-29): the shop's staff, who do not use the app.
 * Each one has a code of their own (EMP001, …) so the system knows who a LINE is. A staff member links their own
 * LINE like a customer: the shop makes a single-use link (QR at the shop, or the link sent to them), it opens the
 * shop chat with the code typed in, one send links that LINE, and the link waits for the shop to confirm.
 * Jobs and quick tasks are then sent to that LINE. Changes save at once.
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { qrDataUrl } from '@/lib/qr-code'
import Image from 'next/image'
import { Copy, Link2Off, MessageCircle, Pencil, Plus, RefreshCw } from 'lucide-react'
import { AppModal, AppModalBody, AppModalHeader } from '@/components/common/AppModal'
import { useToast } from '@/components/common/Toast'
import { useConfirm } from '@/components/common/ConfirmDialogProvider'
import { useDataActions } from '@/components/common/useDataActions'
import { rpc } from '@/lib/db/rpc'
import { createStaffLineLinkCode, unlinkLineContact } from '@/app/actions/line'
import { LineContactInfo, type LineReviewContact } from '@/features/settings/components/LineInviteButton'
import { SETTINGS_INPUT } from '@/features/settings/components/settings-ui'
import { useAutoRefresh } from '@/features/settings/hooks/useAutoRefresh'
import { DataTableFrame, DATA_TABLE_CLASSES, DATA_TABLE_TH_CLASSES, DATA_TABLE_THEAD_CLASSES } from '@/components/common/DataTableFrame'

export interface ShopStaff {
  id: string
  staff_code: string
  name: string
  phone: string | null
  active: boolean
  /** the confirmed or waiting LINE link, null when none */
  contact: LineReviewContact | null
}
interface IssuedCode {
  code: string
  expiresAt: string
  oaUrl: string | null
  qr: string | null
}

function leftText(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000))
  return s ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} นาที` : 'หมดอายุแล้ว'
}

const PILL = 'inline-flex items-center h-5 px-2 rounded-full text-[10px] font-bold whitespace-nowrap'

/** `tabs`: shown first in the toolbar row before the add-staff fields. */
export function ShopStaffPanel({ tabs }: { tabs?: ReactNode }) {
  const { showToast } = useToast()
  const confirm = useConfirm()
  const { confirmSuspend, deleteOrSuspend } = useDataActions()
  const [now, setNow] = useState(() => Date.now())
  const [staff, setStaff] = useState<ShopStaff[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [codes, setCodes] = useState<Record<string, IssuedCode>>({})
  const [lineBusy, setLineBusy] = useState<string | null>(null)
  /** Staff member whose link window is open */
  const [linkFor, setLinkFor] = useState<string | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    try {
      setStaff(await rpc<ShopStaff[]>('shop_staff_list'))
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'โหลดรายชื่อพนักงานไม่สำเร็จ')
    }
  }, [])

  // a staff member who presses the link elsewhere shows up by itself (no รีเฟรช button)
  useAutoRefresh(load)

  // the time left ticks only while the link window is open
  useEffect(() => {
    if (!linkFor) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [linkFor])

  const issueCode = async (staffId: string) => {
    setLineBusy(staffId)
    try {
      const r = await createStaffLineLinkCode(staffId)
      if (!r.success || !r.data) {
        showToast('สร้างลิงก์ไม่สำเร็จ', r.error || 'กรุณาลองใหม่อีกครั้ง', 'ERROR')
        return
      }
      const qr = r.data.oaUrl ? await qrDataUrl(r.data.oaUrl, { margin: 1, width: 160 }).catch(() => null) : null
      setNow(Date.now())
      setCodes((prev) => ({ ...prev, [staffId]: { code: r.data!.code, expiresAt: r.data!.expires_at, oaUrl: r.data!.oaUrl, qr } }))
      setLinkFor(staffId)
    } finally {
      setLineBusy(null)
    }
  }

  const copyLink = async (link: string) => {
    try {
      await navigator.clipboard.writeText(link)
      showToast('คัดลอกลิงก์แล้ว', 'ส่งลิงก์นี้ให้พนักงานกดจากมือถือ', 'SUCCESS')
    } catch {
      showToast('คัดลอกไม่สำเร็จ', 'กรุณาคัดลอกเอง', 'ERROR')
    }
  }

  const unlink = async (s: ShopStaff, contact: LineReviewContact) => {
    const ok = await confirm({
      title: `ยกเลิกการผูก LINE: ${s.name}`,
      message: 'งานที่ยังไม่ส่งถึงพนักงานคนนี้จะถูกยกเลิก และต้องสร้างลิงก์ใหม่เพื่อผูกอีกครั้ง',
      confirmLabel: 'ยกเลิกการผูก',
      danger: true,
    })
    if (!ok) return
    setLineBusy(s.id)
    try {
      const r = await unlinkLineContact(contact.id)
      if (!r.success) {
        showToast('ยกเลิกไม่สำเร็จ', r.error || 'เกิดข้อผิดพลาด', 'ERROR')
        return
      }
      showToast('ยกเลิกการเชื่อมแล้ว', s.name, 'SUCCESS')
      await load()
    } finally {
      setLineBusy(null)
    }
  }

  const statusPill = (s: ShopStaff) =>
    s.contact ? (
      s.contact.needs_review ? (
        <span className={`${PILL} bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300`}>รอร้านตรวจ</span>
      ) : (
        <span className={`${PILL} bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300`}>ผูก LINE แล้ว</span>
      )
    ) : codes[s.id] ? (
      <span className={`${PILL} bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300`}>รอกดลิงก์</span>
    ) : (
      <span className={`${PILL} bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300`}>ยังไม่ผูก</span>
    )

  const lineCell = (s: ShopStaff) => {
    const contact = s.contact
    if (contact) {
      return (
        <span className="inline-flex flex-wrap items-center gap-1.5">
          {contact.display_name && <span className="text-slate-700 dark:text-slate-300">LINE &quot;{contact.display_name}&quot;</span>}
          <LineContactInfo contact={contact} onChanged={() => void load()} />
          <ActionButton variant="danger" icon={<Link2Off />} disabled={lineBusy === s.id} onClick={() => void unlink(s, contact)}>
            ยกเลิกการผูก
          </ActionButton>
        </span>
      )
    }
    return s.active ? (
      <ActionButton variant="share" disabled={lineBusy === s.id} onClick={() => void issueCode(s.id)}>
        สร้างลิงก์
      </ActionButton>
    ) : (
      <span className="text-slate-600 dark:text-slate-400">-</span>
    )
  }

  const resetForm = () => {
    setEditingId(null)
    setName('')
    setPhone('')
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    const n = name.trim()
    if (!n) {
      showToast('กรุณาใส่ชื่อพนักงาน', undefined, 'ERROR')
      return
    }
    setSaving(true)
    try {
      const saved = await rpc<{ id: string; staff_code: string }>('shop_staff_save', { p_id: editingId, p_name: n, p_phone: phone.trim() || null })
      showToast(editingId ? 'แก้ข้อมูลพนักงานแล้ว' : `เพิ่มพนักงาน ${saved.staff_code} แล้ว`, n, 'SUCCESS')
      const isNew = !editingId
      resetForm()
      await load()
      // บันทึกและสร้างลิงก์: the new staff member gets their link at once
      if (isNew) await issueCode(saved.id)
    } catch (err) {
      showToast('บันทึกพนักงานไม่สำเร็จ', err instanceof Error ? err.message : 'ต้องเป็นเจ้าของร้าน', 'ERROR')
    } finally {
      setSaving(false)
    }
  }

  const setActive = async (s: ShopStaff, active: boolean) => {
    setSaving(true)
    try {
      await rpc('shop_staff_set_active', { p_id: s.id, p_active: active })
      showToast(active ? `เปิดใช้งาน ${s.name} แล้ว` : `ระงับการใช้งาน ${s.name} แล้ว`, undefined, 'SUCCESS')
      await load()
    } catch (err) {
      showToast('บันทึกไม่สำเร็จ', err instanceof Error ? err.message : 'เกิดข้อผิดพลาด', 'ERROR')
    } finally {
      setSaving(false)
    }
  }

  const toggleActive = async (s: ShopStaff) => {
    if (s.active && !(await confirmSuspend(`พนักงาน "${s.name}" (${s.staff_code})`))) return
    await setActive(s, !s.active)
  }

  // ลบ only while never used: the database refuses with STAFF_IN_USE and ระงับ is offered instead
  const remove = async (s: ShopStaff) => {
    try {
      await deleteOrSuspend({
        name: `พนักงาน "${s.name}" (${s.staff_code})`,
        remove: async () => {
          await rpc('shop_staff_delete', { p_id: s.id })
          showToast(`ลบ ${s.name} แล้ว`, undefined, 'SUCCESS')
          await load()
        },
        suspend: s.active ? () => setActive(s, false) : undefined,
      })
    } catch (err) {
      showToast('ลบพนักงานไม่สำเร็จ', err instanceof Error ? err.message : 'เกิดข้อผิดพลาด', 'ERROR')
    }
  }

  const list = staff ?? []
  const linkStaff = linkFor ? list.find((s) => s.id === linkFor) : undefined
  const linkCode = linkFor ? codes[linkFor] : undefined
  const linkLeft = linkCode ? new Date(linkCode.expiresAt).getTime() - now : 0

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      {/* Toolbar: add / edit a staff member in one row */}
      <div className={`${TABLE_TOOLBAR_CLASSES} flex flex-wrap items-center`}>
        {tabs}
        <form onSubmit={(e) => void handleSubmit(e)} className="flex-1 min-w-[min(100%,26rem)] flex items-center gap-2">
          <input
            id="staff-name"
            aria-label="ชื่อ-นามสกุลพนักงาน"
            className={`${SETTINGS_INPUT} flex-1 min-w-0`}
            value={name}
            maxLength={100}
            onChange={(e) => setName(e.target.value)}
            placeholder="ชื่อ-นามสกุลพนักงาน"
          />
          <input
            id="staff-phone"
            aria-label="เบอร์โทร"
            className={`${SETTINGS_INPUT} flex-1 min-w-0`}
            value={phone}
            maxLength={20}
            inputMode="tel"
            onChange={(e) => setPhone(e.target.value)}
            placeholder="เบอร์โทร"
          />
          <ActionButton type="submit" variant="primary" icon={editingId ? <Pencil /> : <Plus />} disabled={saving} className="shrink-0">
            {editingId ? 'บันทึกการแก้ไข' : 'บันทึกและสร้างลิงก์'}
          </ActionButton>
          {editingId && (
            <ActionButton variant="cancel" onClick={resetForm} className="shrink-0">
              ยกเลิก
            </ActionButton>
          )}
        </form>
      </div>

      {error && (
        <p role="alert" className="mx-3 my-2 rounded-lg px-2.5 py-1.5 text-xs bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300">
          {error}
        </p>
      )}

      {staff === null && !error && <p className="mx-3 my-2 text-xs text-slate-600 dark:text-slate-400">กำลังโหลดรายชื่อพนักงาน...</p>}

      <DataTableFrame fill rowCount={list.length} className="flex-1 min-h-0 min-w-0 rounded-none bg-transparent">
        <table className={`${DATA_TABLE_CLASSES} text-[11px] leading-tight`}>
          <thead className={`${DATA_TABLE_THEAD_CLASSES} text-slate-700 dark:text-slate-300 border-b border-slate-200 dark:border-slate-700 text-xs`}>
            <tr>
              <th className={`px-3 ${DATA_TABLE_TH_CLASSES}`}>รหัส</th>
              <th className={`px-2 ${DATA_TABLE_TH_CLASSES}`}>ชื่อ</th>
              <th className={`px-2 ${DATA_TABLE_TH_CLASSES}`}>เบอร์โทร</th>
              <th className={`px-2 ${DATA_TABLE_TH_CLASSES}`}>LINE</th>
              <th className={`px-2 text-center ${DATA_TABLE_TH_CLASSES}`}>สถานะ</th>
              <th className={`px-3 text-right ${DATA_TABLE_TH_CLASSES}`}>จัดการ</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
            {list.map((s) => (
              <tr key={s.id} className={`hover:bg-slate-50/80 dark:hover:bg-slate-700/30 transition-colors ${s.active ? '' : 'opacity-60'}`}>
                <td className="px-3 py-2 font-mono font-bold text-blue-600 dark:text-blue-400">{s.staff_code}</td>
                <td className="px-2 py-2 font-bold text-slate-900 dark:text-slate-100">
                  <span className="inline-flex flex-wrap items-center gap-1.5">
                    {s.name}
                    {s.active && statusPill(s)}
                  </span>
                </td>
                <td className="px-2 py-2 tabular-nums text-slate-600 dark:text-slate-400">{s.phone || '-'}</td>
                <td className="px-2 py-2">{lineCell(s)}</td>
                <td className="px-2 py-2 text-center">
                  <span className={`${PILL} ${s.active ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300' : 'bg-slate-200 text-slate-600 dark:bg-slate-700 dark:text-slate-300'}`}>
                    {s.active ? 'ใช้งาน' : 'ระงับ'}
                  </span>
                </td>
                <td className="px-3 py-2 text-right whitespace-nowrap">
                  <ActionButton
                    variant="edit"
                    disabled={saving}
                    onClick={() => {
                      setEditingId(s.id)
                      setName(s.name)
                      setPhone(s.phone || '')
                    }}
                  >
                    แก้ไข
                  </ActionButton>
                  <ActionButton variant={s.active ? 'clear' : 'primary'} disabled={saving} onClick={() => void toggleActive(s)}>
                    {s.active ? 'ระงับ' : 'เปิดใช้งาน'}
                  </ActionButton>
                  <ActionButton variant="danger" disabled={saving} onClick={() => void remove(s)}>
                    ลบ
                  </ActionButton>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </DataTableFrame>

      {linkStaff && linkCode && (
        <AppModal isOpen onClose={() => setLinkFor(null)} size="sm">
          <AppModalHeader title={`ลิงก์ผูก LINE · ${linkStaff.name}`} icon={<MessageCircle />} onClose={() => setLinkFor(null)} />
          <AppModalBody className="space-y-3 text-xs">
            {linkCode.qr && (
              <Image unoptimized width={176} height={176} src={linkCode.qr} alt={`QR ลิงก์ผูก LINE ของ${linkStaff.name}`} className="w-44 h-44 mx-auto rounded-lg bg-white p-1" />
            )}
            <p className="text-slate-600 dark:text-slate-300">
              ลิงก์ผูก LINE ของ{linkStaff.name} ({linkStaff.staff_code}) รหัส{' '}
              <span className="font-mono font-bold text-slate-900 dark:text-slate-100" data-testid="staff-line-code">
                {linkCode.code}
              </span>
            </p>
            {linkCode.oaUrl ? (
              <div className="flex gap-2">
                <input readOnly value={linkCode.oaUrl} aria-label="ลิงก์ผูก LINE" className="flex-1 min-w-0 h-9 px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 font-mono text-[11px] text-slate-700 dark:text-slate-300" />
                <ActionButton variant="share" icon={<Copy />} onClick={() => void copyLink(linkCode.oaUrl as string)}>
                  คัดลอกลิงก์
                </ActionButton>
              </div>
            ) : (
              <p className="rounded-lg px-2.5 py-1.5 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200">
                ใส่ LINE ID ร้านที่ ตั้งค่า › กิจการ เพื่อให้มี QR และลิงก์ · ระหว่างนี้ให้พิมพ์รหัสในแชต LINE ร้าน
              </p>
            )}
            <p className={linkLeft > 0 ? 'text-emerald-700 dark:text-emerald-300' : 'text-red-700 dark:text-red-400'} aria-live="polite">
              {linkLeft > 0 ? (
                <>
                  รอกดลิงก์ ใช้ได้ครั้งเดียว หมดอายุใน <b className="tabular-nums">{leftText(linkLeft)}</b>
                </>
              ) : (
                'ลิงก์หมดอายุแล้ว'
              )}
            </p>
            <ActionButton variant="share" icon={<RefreshCw />} disabled={lineBusy === linkStaff.id} onClick={() => void issueCode(linkStaff.id)}>
              สร้างลิงก์ใหม่
            </ActionButton>
          </AppModalBody>
        </AppModal>
      )}
    </div>
  )
}
