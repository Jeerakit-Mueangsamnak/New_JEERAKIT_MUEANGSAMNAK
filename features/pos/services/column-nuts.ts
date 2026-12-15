/**
 * Column nuts in the cart (owner 2026-12-15). A column line added with its nut switch on carries `nutFor`
 * (the nut product + how many). The system keeps ONE nut line per nut size from those columns:
 * - its quantity is the sum of the columns' nuts, so editing or removing a column changes the nuts with it;
 * - it is always the last line(s) of the cart;
 * - removing the nut line from the cart turns the nuts off for the columns that brought it.
 * Not enough nuts in stock: the column still goes in; the line shows the shortage and a bill cannot be paid
 * until the stock is checked (quotations may still be made).
 */
import type { Product } from '@/lib/types/rental-pos'
import { cartLineListPrice, type CartItem } from '@/features/pos/services/cart-storage'

const signature = (items: CartItem[]) =>
  items.map((i) => `${i.id}:${i.quantity}:${i.nutFor ? `${i.nutFor.productId}=${i.nutFor.quantity}` : ''}:${i.autoNut ? 1 : 0}`).join('|')

/**
 * The cart with its nut lines matching the columns. `hadAutoNut` = nut products that had a nut line the last
 * time (a nut line gone since then was removed by hand). Returns the same array when nothing changes.
 */
export function syncColumnNutLines(items: CartItem[], products: Product[], hadAutoNut: ReadonlySet<string>): CartItem[] {
  const autoLines = items.filter((i) => i.autoNut)
  const removed = new Set([...hadAutoNut].filter((id) => !autoLines.some((l) => l.productId === id)))
  const others = items
    .filter((i) => !i.autoNut)
    .map((i) => (i.nutFor && removed.has(i.nutFor.productId) ? { ...i, nutFor: undefined } : i))

  const totals = new Map<string, number>()
  for (const i of others) {
    if (!i.nutFor || i.nutFor.quantity <= 0) continue
    totals.set(i.nutFor.productId, (totals.get(i.nutFor.productId) ?? 0) + i.nutFor.quantity)
  }

  const nutLines: CartItem[] = []
  for (const [productId, quantity] of totals) {
    const existing = autoLines.find((l) => l.productId === productId)
    const product = products.find((p) => p.id === productId) ?? existing?.product
    if (!product) continue
    const unitPrice = existing?.unitPrice ?? cartLineListPrice({ product, rentalType: 'NORMAL', itemType: 'RENT' }) ?? 0
    const usageCount = existing?.usageCount ?? 1
    nutLines.push({
      ...(existing ?? {
        id: `nut-${productId}-${Date.now()}`,
        productId,
        productName: product.name,
        itemType: 'RENT' as const,
        unitName: product.unit || product.unit_name,
        calculationType: product.calculationType as CartItem['calculationType'],
        calculationLabel: product.calculationLabel,
        rentalType: 'NORMAL' as const,
        usageCount,
        billableDays: 1,
        requiresReturn: true,
        autoNut: true,
      }),
      product,
      quantity,
      unitPrice,
      lineTotal: quantity * unitPrice * Math.max(1, usageCount),
    })
  }

  const next = [...others, ...nutLines]
  return signature(next) === signature(items) ? items : next
}

/** Nut lines that need more than the free stock (the whole cart's use of that nut counts). */
export function columnNutShortages(items: CartItem[], products: Product[]): { name: string; need: number; free: number }[] {
  return items
    .filter((i) => i.autoNut && i.productId)
    .map((line) => {
      const product = products.find((p) => p.id === line.productId) ?? line.product
      const need = items.filter((i) => i.productId === line.productId).reduce((sum, i) => sum + i.quantity, 0)
      const free = Number(product.availableQuantity ?? product.available_qty ?? 0)
      return { name: line.productName || product.name, need, free: Number.isFinite(free) ? free : 0 }
    })
    .filter((s) => s.need > s.free)
}
