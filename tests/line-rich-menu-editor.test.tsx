// @vitest-environment jsdom
import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

/**
 * เมนู LINE › แก้ไขเมนู (owner 2026-12-03): change the text and the picture of each cell; บันทึก stores the cell pictures and
 * the drawn menu picture in shop-images/richmenu/ and saves the cells; คืนค่าเริ่มต้น goes back to the built-in menu.
 * (The canvas drawing itself is the browser's: it is replaced here.)
 */
const m = vi.hoisted(() => ({
  save: vi.fn(),
  reset: vi.fn(),
  toast: vi.fn(),
  confirm: vi.fn(),
  draw: vi.fn(),
  jpeg: vi.fn(),
  upload: vi.fn(),
  shrink: vi.fn(),
}))
vi.mock('@/app/actions/line', () => ({ saveRichMenuDesign: m.save, resetRichMenuDesign: m.reset }))
vi.mock('@/components/common/Toast', () => ({ useToast: () => ({ showToast: m.toast }) }))
vi.mock('@/components/common/ConfirmDialogProvider', () => ({ useConfirm: () => m.confirm }))
vi.mock('@/lib/line/rich-menu-draw', () => ({ drawRichMenu: m.draw, richMenuJpeg: m.jpeg }))
vi.mock('@/lib/storage/shop-images', () => ({ uploadShopImage: m.upload }))
vi.mock('@/lib/line/shrink-photo', () => ({ shrinkPhoto: m.shrink }))

import { LineRichMenuEditor } from '@/features/settings/components/line/LineRichMenuEditor'
import type { RichMenuInfo } from '@/app/actions/line'

const PIC = 'https://proj.supabase.co/storage/v1/object/public/shop-images/richmenu/' + 'a'.repeat(64) + '.jpg'
const menu = (design: RichMenuInfo['design'] = null): RichMenuInfo => ({
  kind: 'GENERAL',
  label: 'บุคคลทั่วไป',
  people: 0,
  on_menu: 0,
  published_at: null,
  items: [],
  image: '/line/rich-menu/GENERAL.png',
  design,
})

async function show(design: RichMenuInfo['design'] = null) {
  const onSaved = vi.fn()
  const onClose = vi.fn()
  await act(async () => {
    render(<LineRichMenuEditor menu={menu(design)} onSaved={onSaved} onClose={onClose} />)
  })
  return { onSaved, onClose }
}
const text = () => screen.getByLabelText(/^ข้อความช่อง/) as HTMLInputElement
const saveBtn = () => screen.getByRole('button', { name: 'บันทึกเมนู' }) as HTMLButtonElement

beforeEach(() => {
  vi.clearAllMocks()
  m.draw.mockResolvedValue(undefined)
  m.jpeg.mockResolvedValue(new Blob(['x'], { type: 'image/jpeg' }))
  m.upload.mockImplementation(async (_folder: string, img: string | Blob) => (typeof img === 'string' ? PIC.replace('a'.repeat(64), 'b'.repeat(64)) : PIC))
  m.save.mockResolvedValue({ success: true, data: { kind: 'GENERAL' } })
  m.reset.mockResolvedValue({ success: true, data: { kind: 'GENERAL' } })
  m.confirm.mockResolvedValue(true)
  m.shrink.mockResolvedValue('data:image/jpeg;base64,AAAA')
})
afterEach(cleanup)

describe('แก้ไขเมนู', () => {
  it('starts from the built-in names, one button per cell in the menu\'s grid; nothing to save yet', async () => {
    await show()
    expect(screen.getAllByRole('button', { name: /^ช่อง \d/ })).toHaveLength(6)
    expect(text().value).toBe('ดูรายการสินค้า')
    expect(text().maxLength).toBe(40)
    expect(saveBtn().disabled).toBe(true)
    expect(screen.queryByRole('button', { name: 'คืนค่าเริ่มต้น' })).toBeNull()
    expect(m.draw).toHaveBeenCalled()
  })

  it('a new text and a picture for cell 2: the picture goes to Storage, then the drawn menu, then the cells are saved', async () => {
    const { onSaved, onClose } = await show()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^ช่อง 2/ }))
    })
    await act(async () => {
      fireEvent.change(text(), { target: { value: 'ถามราคา' } })
    })
    const file = new File(['x'], 'p.png', { type: 'image/png' })
    await act(async () => {
      fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, { target: { files: [file] } })
    })
    expect(m.shrink).toHaveBeenCalledWith(file, 1200, 0.85)
    expect(screen.getByRole('button', { name: 'เปลี่ยนรูป' })).toBeTruthy()
    await act(async () => {
      fireEvent.click(saveBtn())
    })
    const picture = PIC.replace('a'.repeat(64), 'b'.repeat(64))
    expect(m.upload).toHaveBeenCalledWith('richmenu', 'data:image/jpeg;base64,AAAA')
    expect(m.jpeg).toHaveBeenCalledWith('GENERAL', expect.arrayContaining([{ label: 'ถามราคา', image: picture }]))
    expect(m.save).toHaveBeenCalledWith('GENERAL', expect.any(Array), PIC)
    const cells = m.save.mock.calls[0][1] as Array<{ label: string; image: string | null }>
    expect(cells).toHaveLength(6)
    expect(cells[1]).toEqual({ label: 'ถามราคา', image: picture })
    expect(cells[0]).toEqual({ label: 'ดูรายการสินค้า', image: null })
    expect(onSaved).toHaveBeenCalled()
    expect(onClose).toHaveBeenCalled()
  })

  it('an empty text cannot be saved', async () => {
    await show()
    await act(async () => {
      fireEvent.change(text(), { target: { value: '   ' } })
    })
    expect(saveBtn().disabled).toBe(true)
  })

  it('an edited menu starts from its own cells and can go back to the built-in one', async () => {
    const cells = ['ก', 'ข', 'ค', 'ง', 'จ', 'ฉ'].map((label) => ({ label, image: null }))
    const { onSaved } = await show({ cells, image_url: PIC, updated_at: '2026-12-03T01:00:00Z' })
    expect(text().value).toBe('ก')
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'คืนค่าเริ่มต้น' }))
    })
    expect(m.confirm).toHaveBeenCalled()
    expect(m.reset).toHaveBeenCalledWith('GENERAL')
    expect(onSaved).toHaveBeenCalled()
  })

  it('a refused save says why and keeps the edit', async () => {
    m.save.mockResolvedValueOnce({ success: false, error: 'ข้อมูลเมนูไม่ถูกต้อง' })
    const { onClose } = await show()
    await act(async () => {
      fireEvent.change(text(), { target: { value: 'สินค้า' } })
    })
    await act(async () => {
      fireEvent.click(saveBtn())
    })
    expect(m.toast).toHaveBeenCalledWith('บันทึกไม่สำเร็จ', 'ข้อมูลเมนูไม่ถูกต้อง', 'ERROR')
    expect(onClose).not.toHaveBeenCalled()
    expect(text().value).toBe('สินค้า')
  })
})
