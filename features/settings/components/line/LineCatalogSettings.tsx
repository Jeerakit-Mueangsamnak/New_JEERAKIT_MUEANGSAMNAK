'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { NumericInput } from '@/components/common/NumericInput'
import { useToast } from '@/components/common/Toast'
import { ActionButton, TABLE_LINE_COLOUR_CLASSES } from '@/components/common/ActionButton'
import { DATA_TABLE_THEAD_CLASSES } from '@/components/common/DataTableFrame'
import { getLineCatalogAdmin, saveLineCatalog, type LineCatalogCategory, type LineCatalogProduct } from '@/app/actions/line'
import { LineChatPreview, type LineChatBubble } from '@/features/settings/components/LineChatPreview'
import { LineEditorLayout, LineListEmpty } from '@/features/settings/components/LineEditorLayout'
import { SETTINGS_ROW_NUMBER, SettingsSwitch } from '@/features/settings/components/SettingsRows'
import { CardSaveButtons } from '@/features/settings/components/SettingsCards'
import { useLeaveGuard } from '@/features/settings/hooks/useLeaveGuard'
import { useSystemSettings } from '@/lib/contexts/SystemSettingsContext'

/**
 * ตั้งค่า › รายการสินค้า (OWNER, owner 2026-12-02): three columns. Left: the categories, each with its display order in
 * front of the name and its show switch; the page's บันทึก / คืนค่า at the bottom. Middle: the products of the category
 * picked, each with a show switch and a price switch, เลือกทั้งหมด / ล้างทั้งหมด under them. Right: what LINE shows.
 * A category shows in LINE when its switch is on and at least one of its products is shown; switching a category on with
 * no product shown shows all of its products. A product the shop switched off never shows.
 */
const baht = (n: number | null) => (n === null ? '-' : n.toLocaleString('th-TH', { maximumFractionDigits: 2 }))
const byOrder = (a: LineCatalogCategory, b: LineCatalogCategory) => a.line_order - b.line_order || a.name.localeCompare(b.name, 'th')
const clone = (cats: LineCatalogCategory[]) => cats.map((c) => ({ ...c, products: c.products.map((p) => ({ ...p })) }))
const shownInLine = (c: LineCatalogCategory) => c.line_listed && c.active && c.products.some((p) => p.line_listed && p.active)

function priceText(p: LineCatalogProduct): string {
  return [p.can_rent ? `เช่า ${baht(p.rental_price)}` : '', p.can_sell ? `ขาย ${baht(p.sale_price)}` : ''].filter(Boolean).join(' · ')
}

export function LineCatalogSettings() {
  const { showToast } = useToast()
  const { settings } = useSystemSettings()
  const shopName = settings.business.businessName.trim() || 'ร้านของคุณ'
  const [saved, setSaved] = useState<LineCatalogCategory[] | null>(null)
  const [draft, setDraft] = useState<LineCatalogCategory[]>([])
  const [view, setView] = useState<string[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    setError(null)
    const r = await getLineCatalogAdmin()
    if (!r.success || !r.data) return setError(r.error || 'โหลดรายการสินค้าไม่สำเร็จ')
    const cats = r.data.categories
    const ids = [...cats].sort(byOrder).map((c) => c.id)
    setSaved(cats)
    setDraft(clone(cats))
    setView(ids)
    setSelectedId((id) => (id && ids.includes(id) ? id : (ids[0] ?? null)))
  }, [])
  useEffect(() => {
    void load()
  }, [load])

  // the left list keeps its order while a number is typed and sorts again when the box is left (or after บันทึก)
  const resort = () => setView([...draft].sort(byOrder).map((c) => c.id))
  const ordered = view.map((id) => draft.find((c) => c.id === id)).filter((c): c is LineCatalogCategory => Boolean(c))
  const selected = draft.find((c) => c.id === selectedId) ?? null

  const changes = useMemo(() => {
    const cats: Array<{ id: string; listed: boolean; order: number }> = []
    const prods: Array<{ id: string; listed: boolean; show_price: boolean }> = []
    for (const c of draft) {
      const s = saved?.find((x) => x.id === c.id)
      if (!s || s.line_listed !== c.line_listed || s.line_order !== c.line_order) cats.push({ id: c.id, listed: c.line_listed, order: c.line_order })
      for (const p of c.products) {
        const sp = s?.products.find((x) => x.id === p.id)
        if (!sp || sp.line_listed !== p.line_listed || sp.line_show_price !== p.line_show_price) prods.push({ id: p.id, listed: p.line_listed, show_price: p.line_show_price })
      }
    }
    return { cats, prods }
  }, [draft, saved])
  const dirty = changes.cats.length + changes.prods.length > 0
  useLeaveGuard(dirty)

  const patchCategory = (id: string, f: (c: LineCatalogCategory) => LineCatalogCategory) => setDraft((d) => d.map((c) => (c.id === id ? f(c) : c)))
  const setCategoryShown = (id: string, on: boolean) =>
    patchCategory(id, (x) => ({
      ...x,
      line_listed: on,
      // switched on with nothing chosen: show every product of it
      products: on && !x.products.some((p) => p.line_listed) ? x.products.map((p) => ({ ...p, line_listed: true })) : x.products,
    }))
  const setProduct = (catId: string, productId: string, patch: Partial<LineCatalogProduct>) =>
    patchCategory(catId, (x) => ({
      ...x,
      products: x.products.map((p) => (p.id === productId ? { ...p, ...patch } : p)),
      // a product switched on in a hidden category shows the category too
      line_listed: patch.line_listed === true ? true : x.line_listed,
    }))
  const setAllProducts = (catId: string, on: boolean) =>
    patchCategory(catId, (x) => ({ ...x, line_listed: on ? true : x.line_listed, products: x.products.map((p) => ({ ...p, line_listed: on })) }))

  const save = async () => {
    setSaving(true)
    try {
      const r = await saveLineCatalog(changes.cats, changes.prods)
      if (!r.success) return showToast('บันทึกไม่สำเร็จ', r.error, 'ERROR')
      showToast('บันทึกแล้ว', 'บันทึกรายการสินค้าใน LINE เรียบร้อย', 'SUCCESS')
      await load()
    } finally {
      setSaving(false)
    }
  }
  const reset = () => {
    if (!saved) return
    setDraft(clone(saved))
    setView([...saved].sort(byOrder).map((c) => c.id))
  }

  // what LINE shows: the categories in their order, and the products of the one picked
  const lineCats = [...draft].sort(byOrder).filter(shownInLine)
  const pickedItems = selected && shownInLine(selected) ? selected.products.filter((p) => p.line_listed && p.active).slice(0, 4) : []
  const bubbles: LineChatBubble[] =
    lineCats.length === 0
      ? [{ from: 'shop', text: 'ยังไม่มีรายการสินค้าให้แสดง', empty: true }]
      : [
          { from: 'me', text: 'ดูรายการสินค้า' },
          { from: 'shop', text: 'เลือกหมวดสินค้าที่สนใจได้เลย', buttons: lineCats.slice(0, 4).map((c) => c.name) },
          ...(selected && pickedItems.length > 0
            ? [
                { from: 'me' as const, text: selected.name },
                { from: 'shop' as const, text: pickedItems.map((p) => (p.line_show_price && priceText(p) ? `${p.name}\n${priceText(p)} บาท` : p.name)).join('\n\n') },
              ]
            : []),
        ]

  const list = (() => {
    if (error)
      return (
        <li className="px-2.5 py-6 flex flex-col items-center gap-2 text-xs text-red-600 dark:text-red-400">
          <span>{error}</span>
          <ActionButton variant="neutral" onClick={() => void load()}>
            ลองใหม่
          </ActionButton>
        </li>
      )
    if (!saved) return <LineListEmpty text="กำลังโหลด…" />
    if (ordered.length === 0) return <LineListEmpty text="ยังไม่มีหมวดหมู่สินค้า" />
    return ordered.map((c) => {
      const active = c.id === selectedId
      const ticked = c.products.filter((p) => p.line_listed).length
      return (
        <li
          key={c.id}
          className={`flex items-center gap-2 rounded-lg px-2 py-1.5 ${active ? 'bg-white dark:bg-slate-800 ring-1 ring-slate-200 dark:ring-slate-700' : 'hover:bg-white/60 dark:hover:bg-slate-800/60'}`}
        >
          <NumericInput
            aria-label={`ลำดับการแสดงของหมวด ${c.name}`}
            value={c.line_order}
            min={0}
            max={9999}
            allowDecimals={false}
            defaultValueOnBlur={0}
            onChange={(v) => patchCategory(c.id, (x) => ({ ...x, line_order: v === '' ? 0 : v }))}
            onBlur={resort}
            className={`${SETTINGS_ROW_NUMBER} shrink-0`}
          />
          <button type="button" aria-current={active} onClick={() => setSelectedId(c.id)} className="flex-1 min-w-0 text-left cursor-pointer">
            <span className={`block text-xs truncate ${active ? 'font-bold text-slate-900 dark:text-slate-100' : 'text-slate-800 dark:text-slate-200'}`}>
              {c.name}
              {!c.active && ' (ปิดใช้งาน)'}
            </span>
            <span className="block text-[10px] text-slate-600 dark:text-slate-400 tabular-nums">
              แสดง {ticked} จาก {c.products.length} รายการ
            </span>
          </button>
          <SettingsSwitch label={`แสดงหมวด ${c.name}`} checked={c.line_listed} onChange={(on) => setCategoryShown(c.id, on)} />
        </li>
      )
    })
  })()

  return (
    <LineEditorLayout
      split
      listTitle="หมวดหมู่"
      list={list}
      listFooter={saved && <CardSaveButtons label="บันทึก" dirty={dirty} saving={saving} onSave={() => void save()} onCancel={reset} />}
      workTitle={
        selected ? (
          <>
            <span className="min-w-0 truncate">สินค้าในหมวด {selected.name}</span>
            <span className="shrink-0 text-[11px] font-semibold text-slate-600 dark:text-slate-400 tabular-nums">
              แสดง {selected.products.filter((p) => p.line_listed).length} จาก {selected.products.length} รายการ
            </span>
          </>
        ) : (
          'สินค้าในหมวด'
        )
      }
      previewTitle="ตัวอย่างใน LINE"
      preview={<LineChatPreview shopName={shopName} caption={<b className="text-slate-800 dark:text-slate-200">คนที่เพิ่มเพื่อนจะเห็นแบบนี้</b>} bubbles={bubbles} />}
    >
      {selected ? (
        <>
          {selected.products.length === 0 ? (
            <p className="py-6 text-center text-xs text-slate-500 dark:text-slate-400">หมวดนี้ยังไม่มีสินค้า</p>
          ) : (
            <div className={`rounded-xl border ${TABLE_LINE_COLOUR_CLASSES} bg-white dark:bg-slate-800 overflow-hidden`}>
              <div className={`${DATA_TABLE_THEAD_CLASSES} px-3 py-2 grid grid-cols-[minmax(0,1fr)_auto_auto] gap-3 items-center text-xs border-b ${TABLE_LINE_COLOUR_CLASSES}`}>
                <span>สินค้า</span>
                <span className="w-10 text-center">แสดง</span>
                <span className="w-10 text-center">ราคา</span>
              </div>
              <ul className="divide-y divide-[#acacad]">
                {selected.products.map((p) => (
                  <li key={p.id} className="px-3 py-2 grid grid-cols-[minmax(0,1fr)_auto_auto] gap-3 items-center">
                    <span className="min-w-0">
                      <span className={`block text-xs truncate ${p.active ? 'text-slate-900 dark:text-slate-100' : 'text-slate-500 dark:text-slate-400'}`}>
                        {p.name}
                        {!p.active && ' (ปิดใช้งาน)'}
                      </span>
                      <span className="block text-[10px] tabular-nums text-slate-600 dark:text-slate-400">{priceText(p)}</span>
                    </span>
                    <span className="w-10 flex justify-center">
                      <SettingsSwitch label={`แสดง ${p.name}`} checked={p.line_listed} onChange={(on) => setProduct(selected.id, p.id, { line_listed: on })} />
                    </span>
                    <span className="w-10 flex justify-center">
                      <SettingsSwitch
                        label={`แสดงราคา ${p.name}`}
                        checked={p.line_show_price}
                        disabled={!p.line_listed}
                        onChange={(on) => setProduct(selected.id, p.id, { line_show_price: on })}
                      />
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {selected.products.length > 0 && (
            <div className="flex gap-2 justify-end">
              <ActionButton variant="primary" onClick={() => setAllProducts(selected.id, true)}>
                เลือกทั้งหมด
              </ActionButton>
              <ActionButton variant="clear" onClick={() => setAllProducts(selected.id, false)}>
                ล้างทั้งหมด
              </ActionButton>
            </div>
          )}
        </>
      ) : (
        saved && <p className="py-6 text-center text-xs text-slate-500 dark:text-slate-400">เลือกหมวดทางซ้าย</p>
      )}
    </LineEditorLayout>
  )
}
