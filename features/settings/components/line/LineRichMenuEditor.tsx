'use client'

import { useEffect, useRef, useState } from 'react'
import { ImagePlus, Trash2 } from 'lucide-react'
import { ActionButton } from '@/components/common/ActionButton'
import { useToast } from '@/components/common/Toast'
import { useConfirm } from '@/components/common/ConfirmDialogProvider'
import { resetRichMenuDesign, saveRichMenuDesign, type RichMenuInfo } from '@/app/actions/line'
import { RICH_MENU_LABEL_MAX, richMenuGrid } from '@/lib/line/rich-menu'
import { drawRichMenu, richMenuJpeg, type RichMenuCellDesign } from '@/lib/line/rich-menu-draw'
import { shrinkPhoto } from '@/lib/line/shrink-photo'
import { uploadShopImage } from '@/lib/storage/shop-images'
import { SETTINGS_ROW_INPUT, SettingsRow, SettingsRowsCard } from '@/features/settings/components/SettingsRows'
import { CardSaveButtons } from '@/features/settings/components/SettingsCards'
import { useLeaveGuard } from '@/features/settings/hooks/useLeaveGuard'

/**
 * เมนู LINE › แก้ไขเมนู (OWNER, owner 2026-12-03): a text and a picture for each cell of one menu. The picture of the whole
 * menu is drawn here as it changes (same look as the built-in one), and on บันทึก it is stored in shop-images/richmenu/
 * with the cells. What a button does never changes. LINE shows the new menu after เผยแพร่.
 */
const sameCells = (a: readonly RichMenuCellDesign[], b: readonly RichMenuCellDesign[]) =>
  a.length === b.length && a.every((c, i) => c.label === b[i].label && c.image === b[i].image)

export function LineRichMenuEditor({ menu, onSaved, onClose }: { menu: RichMenuInfo; onSaved: () => Promise<void> | void; onClose: () => void }) {
  const { showToast } = useToast()
  const confirm = useConfirm()
  const grid = richMenuGrid(menu.kind)
  const start: RichMenuCellDesign[] = menu.design?.cells ?? grid.labels.map((label) => ({ label, image: null }))
  const [cells, setCells] = useState<RichMenuCellDesign[]>(start)
  const [picked, setPicked] = useState(0)
  const [saving, setSaving] = useState(false)
  const [drawError, setDrawError] = useState<string | null>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const dirty = !sameCells(cells, start)
  useLeaveGuard(dirty)

  // the picture follows every change
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    let gone = false
    drawRichMenu(canvas, menu.kind, cells)
      .then(() => !gone && setDrawError(null))
      .catch(() => !gone && setDrawError('วาดรูปเมนูไม่สำเร็จ'))
    return () => {
      gone = true
    }
  }, [cells, menu.kind])

  const cell = cells[picked]
  const setCell = (patch: Partial<RichMenuCellDesign>) => setCells((cs) => cs.map((c, i) => (i === picked ? { ...c, ...patch } : c)))
  const labelBad = cells.some((c) => c.label.trim().length < 1 || c.label.trim().length > RICH_MENU_LABEL_MAX)

  const pickPicture = async (file: File | undefined) => {
    if (!file) return
    if (!file.type.startsWith('image/')) return showToast('เลือกรูปไม่ได้', 'กรุณาเลือกไฟล์รูปภาพ', 'ERROR')
    try {
      setCell({ image: await shrinkPhoto(file, 1200, 0.85) })
    } catch {
      showToast('เลือกรูปไม่ได้', 'อ่านรูปนี้ไม่ได้ กรุณาเลือกรูปอื่น', 'ERROR')
    }
  }

  const save = async () => {
    if (labelBad) return showToast('บันทึกไม่ได้', `ข้อความแต่ละช่องต้องมี 1–${RICH_MENU_LABEL_MAX} ตัวอักษร`, 'ERROR')
    setSaving(true)
    try {
      // pictures picked just now go to Storage first, then the whole menu picture is drawn from the stored ones
      const stored = await Promise.all(
        cells.map(async (c) => ({ label: c.label.trim(), image: c.image && c.image.startsWith('data:') ? await uploadShopImage('richmenu', c.image) : c.image })),
      )
      const picture = await richMenuJpeg(menu.kind, stored)
      const imageUrl = await uploadShopImage('richmenu', picture)
      const r = await saveRichMenuDesign(menu.kind, stored, imageUrl)
      if (!r.success) return showToast('บันทึกไม่สำเร็จ', r.error, 'ERROR')
      showToast('บันทึกเมนูแล้ว', `กด "เผยแพร่ใหม่" เพื่อให้เมนู${menu.label}ใน LINE เปลี่ยนตาม`, 'SUCCESS')
      await onSaved()
      onClose()
    } catch (err: unknown) {
      showToast('บันทึกไม่สำเร็จ', err instanceof Error && /[ก-๙]/.test(err.message) ? err.message : 'อัปโหลดรูปไม่สำเร็จ กรุณาลองใหม่', 'ERROR')
    } finally {
      setSaving(false)
    }
  }

  const reset = async () => {
    const ok = await confirm({
      title: `คืนค่าเริ่มต้นเมนู${menu.label}`,
      message: 'ข้อความและรูปที่แก้ไว้จะหายไป เมนูกลับเป็นแบบเดิมของระบบ (มีผลใน LINE เมื่อกดเผยแพร่ใหม่)',
      confirmLabel: 'คืนค่าเริ่มต้น',
      danger: true,
    })
    if (!ok) return
    setSaving(true)
    try {
      const r = await resetRichMenuDesign(menu.kind)
      if (!r.success) return showToast('คืนค่าไม่สำเร็จ', r.error, 'ERROR')
      showToast('คืนค่าเริ่มต้นแล้ว', `เมนู${menu.label}`, 'SUCCESS')
      await onSaved()
      onClose()
    } finally {
      setSaving(false)
    }
  }

  return (
    <SettingsRowsCard
      title={`แก้ไขเมนู${menu.label}`}
      footer={
        <>
          {menu.design && (
            <ActionButton variant="danger" disabled={saving} onClick={() => void reset()}>
              คืนค่าเริ่มต้น
            </ActionButton>
          )}
          <ActionButton variant="neutral" disabled={saving} onClick={onClose}>
            ปิด
          </ActionButton>
          <CardSaveButtons label="บันทึกเมนู" dirty={dirty && !labelBad} saving={saving} onSave={() => void save()} onCancel={() => setCells(start)} />
        </>
      }
    >
      <div className="p-3 space-y-3">
        <canvas ref={canvasRef} aria-label={`ตัวอย่างเมนู${menu.label}`} className="w-full h-auto rounded-lg border border-slate-200 dark:border-slate-700" />
        {drawError && <p className="text-[11px] text-red-600 dark:text-red-400">{drawError}</p>}
        {/* the cells in the menu's own grid: pick one to change it */}
        <div className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${grid.cols}, minmax(0, 1fr))` }} role="group" aria-label="ช่องของเมนู">
          {cells.map((c, i) => (
            <button
              key={i}
              type="button"
              aria-pressed={i === picked}
              onClick={() => setPicked(i)}
              className={`min-h-12 px-2 py-1.5 rounded-lg border text-[11px] font-bold leading-tight cursor-pointer ${
                i === picked
                  ? 'border-emerald-700 bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                  : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-200'
              }`}
            >
              ช่อง {i + 1}
              <span className="block font-semibold truncate">{c.label || '-'}</span>
            </button>
          ))}
        </div>
      </div>
      <SettingsRow label={<label htmlFor="rich-menu-cell-label">{`ข้อความช่อง ${picked + 1}`}</label>}>
        <span className="text-[10px] tabular-nums text-slate-600 dark:text-slate-400">
          {cell.label.trim().length}/{RICH_MENU_LABEL_MAX}
        </span>
        <input
          id="rich-menu-cell-label"
          value={cell.label}
          maxLength={RICH_MENU_LABEL_MAX}
          onChange={(e) => setCell({ label: e.target.value })}
          className={SETTINGS_ROW_INPUT}
        />
      </SettingsRow>
      <SettingsRow label={`รูปช่อง ${picked + 1}`}>
        {cell.image && (
          // eslint-disable-next-line @next/next/no-img-element -- the shop's own picture (data URL or its public bucket)
          <img src={cell.image} alt={`รูปช่อง ${picked + 1}`} className="h-10 w-16 object-cover rounded border border-slate-200 dark:border-slate-700" />
        )}
        <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => void pickPicture(e.target.files?.[0]).finally(() => (e.target.value = ''))} />
        <ActionButton variant="info" icon={<ImagePlus />} disabled={saving} onClick={() => fileRef.current?.click()}>
          {cell.image ? 'เปลี่ยนรูป' : 'ใส่รูป'}
        </ActionButton>
        {cell.image && (
          <ActionButton variant="danger" icon={<Trash2 />} disabled={saving} onClick={() => setCell({ image: null })}>
            ลบรูป
          </ActionButton>
        )}
      </SettingsRow>
    </SettingsRowsCard>
  )
}
