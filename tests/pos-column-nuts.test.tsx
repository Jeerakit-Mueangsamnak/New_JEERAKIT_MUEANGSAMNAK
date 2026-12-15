// @vitest-environment jsdom
import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { Product } from '@/lib/types/rental-pos'
import type { CartItem } from '@/features/pos/services/cart-storage'
import { columnNutPlan } from '@/features/pos/services/accessory-rules'
import { columnNutShortages, syncColumnNutLines } from '@/features/pos/services/column-nuts'
import { QuantityModal } from '@/features/pos/components/QuantityModal'

afterEach(cleanup)

const product = (id: string, name: string, category: string, listItem: string | undefined, available = 100): Product =>
  ({ id, name, code: id, category, listItem, status: 'ACTIVE', productType: 'RENT', rentPrice: 20, unit: 'ต้น', availableQuantity: available, isChargeable: true }) as unknown as Product

const NUT14 = { ...product('n14', 'น็อต 14"', 'อื่นๆ', 'น็อต', 150), isChargeable: false, rentPrice: 0 } as Product
const NUT12 = { ...product('n12', 'น็อต 12"', 'อื่นๆ', 'น็อต', 500), isChargeable: false, rentPrice: 0 } as Product
const COL20x3 = product('c1', 'แบบเสา 20x20x3.00', 'แบบเสา', 'แบบเสา(8)20x20')
const COL20x2 = product('c2', 'แบบเสา 20x20x2.00', 'แบบเสา', 'แบบเสา(8)20x20')
const PRODUCTS = [NUT14, NUT12, COL20x3, COL20x2]

const column = (id: string, p: Product, qty: number, nuts: number | null): CartItem =>
  ({
    id, product: p, productId: p.id, productName: p.name, rentalType: 'NORMAL', itemType: 'RENT', quantity: qty, unitPrice: 20,
    usageCount: 1, lineTotal: qty * 20, nutFor: nuts === null ? undefined : { productId: 'n14', quantity: nuts },
  }) as CartItem

describe('column nut plan (owner 2026-12-15)', () => {
  it('section picks the nut, height the nuts per column; nuts and other หมวด are not columns', () => {
    expect(columnNutPlan(COL20x3, PRODUCTS)).toEqual({ inch: 14, perColumn: 12, nut: NUT14 })
    expect(columnNutPlan(product('x', 'แบบเสา 15x15x2.00', 'แบบเสา', 'แบบเสา(6)15x15'), PRODUCTS)?.perColumn).toBe(8)
    expect(columnNutPlan(product('x', 'แบบเสา 25x25x1.00', 'แบบเสา', 'a'), PRODUCTS)).toEqual({ inch: 16, perColumn: 4, nut: null })
    expect(columnNutPlan(product('x', 'แบบคาน 40x2.75', 'แบบคาน', 'a'), PRODUCTS)).toBeNull()
    expect(columnNutPlan(product('x', 'แบบเสา 20x20x2.75', 'แบบเสา', 'a'), PRODUCTS)).toBeNull()
  })
})

describe('nut lines follow the columns', () => {
  it('one line per nut size, at the bottom, sum of the columns; edit / remove columns changes it', () => {
    let cart = syncColumnNutLines([column('a', COL20x3, 10, 120), column('b', COL20x2, 5, 40)], PRODUCTS, new Set())
    expect(cart.map((i) => i.id).slice(0, 2)).toEqual(['a', 'b'])
    expect(cart[2]).toMatchObject({ autoNut: true, productId: 'n14', quantity: 160 })

    // edit column a to 5 columns (60 nuts)
    cart = syncColumnNutLines(cart.map((i) => (i.id === 'a' ? { ...i, quantity: 5, nutFor: { productId: 'n14', quantity: 60 } } : i)), PRODUCTS, new Set(['n14']))
    expect(cart.find((i) => i.autoNut)?.quantity).toBe(100)

    // a line moved under the nut line goes back above it
    const nut = cart.find((i) => i.autoNut)!
    cart = syncColumnNutLines([nut, ...cart.filter((i) => !i.autoNut)], PRODUCTS, new Set(['n14']))
    expect(cart[cart.length - 1].autoNut).toBe(true)

    // remove both columns: the nut line goes too
    cart = syncColumnNutLines(cart.filter((i) => i.autoNut), PRODUCTS, new Set(['n14']))
    expect(cart).toEqual([])
  })

  it('removing the nut line by hand turns the nuts off for those columns', () => {
    const cart = syncColumnNutLines([column('a', COL20x3, 10, 120)], PRODUCTS, new Set(['n14']))
    expect(cart).toHaveLength(1)
    expect(cart[0].nutFor).toBeUndefined()
  })

  it('switch off = no nut line; unchanged cart = same array', () => {
    const items = [column('a', COL20x3, 10, null)]
    expect(syncColumnNutLines(items, PRODUCTS, new Set())).toBe(items)
  })

  it('not enough nuts in stock is reported (column stays in)', () => {
    const cart = syncColumnNutLines([column('a', COL20x3, 20, 240)], PRODUCTS, new Set())
    expect(cart).toHaveLength(2)
    expect(columnNutShortages(cart, PRODUCTS)).toEqual([{ name: 'น็อต 14"', need: 240, free: 150 }])
  })
})

describe('quantity window nut box', () => {
  const plan = { inch: 14, perColumn: 12, nutName: 'น็อต 14"', nutFree: 150 }

  it('switch on at first, box = columns × nuts per column, follows the count, can be typed over, off = no nuts', () => {
    const onAdd = vi.fn()
    render(<QuantityModal product={COL20x3} onAdd={onAdd} onClose={() => {}} nutPlan={plan} />)
    const box = screen.getByLabelText('จำนวนน็อต 14"') as HTMLInputElement
    const sw = screen.getByRole('switch') as HTMLInputElement
    expect(sw.checked).toBe(true)
    expect(box.value).toBe('12')

    fireEvent.click(screen.getByRole('button', { name: '5' }))
    expect(box.value).toBe('60')
    fireEvent.change(box, { target: { value: '70' } })
    fireEvent.click(screen.getByText('เพิ่มลงตะกร้า'))
    expect(onAdd.mock.calls[0][0]).toMatchObject({ quantity: 5, nutQuantity: 70 })
  })

  it('switch off: box locked, nothing added; too few nuts: warning but the column can still be added', () => {
    const onAdd = vi.fn()
    render(<QuantityModal product={COL20x3} onAdd={onAdd} onClose={() => {}} nutPlan={plan} />)
    fireEvent.click(screen.getByRole('button', { name: '20' }))
    expect(screen.getByRole('alert').textContent).toContain('ขาด 90')
    fireEvent.click(screen.getByRole('switch'))
    expect((screen.getByLabelText('จำนวนน็อต 14"') as HTMLInputElement).disabled).toBe(true)
    fireEvent.click(screen.getByText('เพิ่มลงตะกร้า'))
    expect(onAdd.mock.calls[0][0]).toMatchObject({ quantity: 20, nutQuantity: null })
  })
})
