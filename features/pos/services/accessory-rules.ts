/**
 * Accessory windows (owner 2026-11-09): column nuts and scaffold parts are added to a bill by formula.
 * The lines are ordinary rental lines: no rental charge (the products are "ไม่คิดเงิน"), stock is held and
 * returned through the normal bill flow, and loss / damage is charged at return from each product's own
 * fees.
 *
 * Shop set-up: one "รายการ" per window — every nut size sits in หมวด แบบเสา › รายการ "น็อต" (owner 2026-11-12;
 * the size is in the product name, e.g. 'น็อต 16"'); every scaffold part sits in หมวด อื่นๆ › รายการ
 * "อุปกรณ์นั่งร้าน" (the part is the start of the name: กากบาท / ครอบนั่งร้าน / ข้อต่อ). The POS shows each of
 * these รายการ as ONE card.
 */
import type { Product } from '@/lib/types/rental-pos'

export const NUT_LIST_ITEM = 'น็อต'
export const SCAFFOLD_LIST_ITEM = 'อุปกรณ์นั่งร้าน'
/** The หมวด whose รายการ holds each window's products (owner 2026-11-12: nuts in แบบเสา). */
export const ACCESSORY_CATEGORY_OF = { NUT: 'แบบเสา', SCAFFOLD: 'อื่นๆ' } as const
/**
 * Nuts are also found in หมวด อื่นๆ › รายการ "น็อต", where the shop's nuts still sit (owner 2026-11-20: the nut card
 * was missing because of that), so moving them is not needed.
 */
const NUT_CATEGORIES = [ACCESSORY_CATEGORY_OF.NUT, ACCESSORY_CATEGORY_OF.SCAFFOLD]

/** Column section → nut length (inches). */
export const NUT_SECTIONS = [
  { label: 'เสา 15×15', size: 15, inch: 12 },
  { label: 'เสา 20×20', size: 20, inch: 14 },
  { label: 'เสา 25×25', size: 25, inch: 16 },
] as const

/** Column height → nuts per column. */
export const NUT_HEIGHTS = [
  { label: '1.00 ม.', metres: 1, perColumn: 4 },
  { label: '1.50 ม.', metres: 1.5, perColumn: 6 },
  { label: '2.00 ม.', metres: 2, perColumn: 8 },
  { label: '3.00 ม.', metres: 3, perColumn: 12 },
  { label: '3.50 ม.', metres: 3.5, perColumn: 14 },
] as const

/** One scaffold set uses these parts (owner 2026-11-09: joints are counted in pieces). */
export const SCAFFOLD_PARTS = [
  { key: 'CROSS', label: 'กากบาท', perSet: 1 },
  { key: 'CAP', label: 'ครอบนั่งร้าน', perSet: 1 },
  { key: 'JOINT', label: 'ข้อต่อ', perSet: 4 },
] as const
export type ScaffoldPartKey = (typeof SCAFFOLD_PARTS)[number]['key']
export type AccessoryWindow = 'NUT' | 'SCAFFOLD'

const squash = (s: string | null | undefined) => (s || '').replace(/\s+/g, '')

export const nutTotal = (perColumn: number, columns: number) => Math.max(0, perColumn) * Math.max(0, Math.floor(columns))

export function scaffoldPartQuantities(sets: number): Record<ScaffoldPartKey, number> {
  const n = Math.max(0, Math.floor(sets))
  return Object.fromEntries(SCAFFOLD_PARTS.map((p) => [p.key, p.perSet * n])) as Record<ScaffoldPartKey, number>
}

/**
 * The POS หมวด whose cards the accessory card follows, always last (owner 2026-11-11): น็อต → แบบเสา,
 * อุปกรณ์นั่งร้าน → นั่งร้าน. The products themselves stay in หมวด อื่นๆ.
 */
export const ACCESSORY_HOST_CATEGORY: Record<AccessoryWindow, string> = { NUT: 'แบบเสา', SCAFFOLD: 'นั่งร้าน' }

/** The name among `categoryNames` that hosts this window's card (spaces ignored); null = not on screen. */
export function accessoryHostCategory(window: AccessoryWindow, categoryNames: readonly string[]): string | null {
  return categoryNames.find((name) => squash(name) === squash(ACCESSORY_HOST_CATEGORY[window])) ?? null
}

/** Which accessory window a product belongs to (by its หมวด › รายการ); null = an ordinary product. */
export function accessoryWindowFor(product: Pick<Product, 'category' | 'listItem'>): AccessoryWindow | null {
  const category = squash(product.category)
  const item = squash(product.listItem)
  if (item === squash(NUT_LIST_ITEM) && NUT_CATEGORIES.some((c) => squash(c) === category)) return 'NUT'
  if (category === squash(ACCESSORY_CATEGORY_OF.SCAFFOLD) && item === squash(SCAFFOLD_LIST_ITEM)) return 'SCAFFOLD'
  return null
}

const inGroup = (products: Product[], window: AccessoryWindow) =>
  products.filter((p) => p.status === 'ACTIVE' && accessoryWindowFor(p) === window)

/** Inches written in a nut's name: "น็อต 16นิ้ว" or 'น็อต 14"' (also ” ″) → the number. */
export function nutInches(name: string | null | undefined): number | null {
  const m = /(\d+)\s*(?:นิ้ว|"|”|″)/.exec(name || '')
  return m ? Number(m[1]) : null
}

/** The active nut of this length in รายการ "น็อต" (null when none is set up). */
export function findNutProduct(products: Product[], inch: number): Product | null {
  return inGroup(products, 'NUT').find((p) => nutInches(p.name) === inch) ?? null
}

/** The active scaffold part in รายการ "อุปกรณ์นั่งร้าน" whose name starts with the part's name. */
export function findScaffoldPart(products: Product[], key: ScaffoldPartKey): Product | null {
  const label = squash(SCAFFOLD_PARTS.find((p) => p.key === key)!.label)
  return inGroup(products, 'SCAFFOLD').find((p) => squash(p.name).startsWith(label)) ?? null
}

/**
 * Nuts of a column product (owner 2026-12-15: a column added to the cart brings its nuts). The column is a
 * product of หมวด แบบเสา named "<section>x<section>x<height>" (e.g. "แบบเสา 20x20x3.00"); its section picks the nut
 * length and its height the nuts per column, from the tables above. null = not a column, or a size the tables do
 * not have (no number is made up).
 */
export function columnNutPlan(
  column: Pick<Product, 'category' | 'listItem' | 'name'>,
  products: Product[]
): { inch: number; perColumn: number; nut: Product | null } | null {
  if (squash(column.category) !== squash(ACCESSORY_CATEGORY_OF.NUT) || accessoryWindowFor(column)) return null
  const m = /(\d+)\s*[x×X]\s*(\d+)\s*[x×X]\s*(\d+(?:\.\d+)?)/.exec(column.name || '')
  if (!m || m[1] !== m[2]) return null
  const section = NUT_SECTIONS.find((s) => s.size === Number(m[1]))
  const height = NUT_HEIGHTS.find((h) => Math.abs(h.metres - Number(m[3])) < 0.001)
  if (!section || !height) return null
  return { inch: section.inch, perColumn: height.perColumn, nut: findNutProduct(products, section.inch) }
}

/** A rental product the shop does not charge rent for (shown as "ไม่คิดเงิน"). */
export const isNoChargeRental = (p: Pick<Product, 'isChargeable'>) => p.isChargeable === false

/**
 * A bill line of a "ไม่คิดเงิน" rental (owner 2026-11-09): only จำนวน and หน่วย are shown, the money
 * columns are "-". The product's flag decides; a line whose flag is not known counts only when it
 * carries no money at all (never a line whose price was overridden to 0).
 */
export const isNoChargeBillLine = (line: { rentalType?: string | null; isNoCharge?: boolean; isChargeable?: boolean; dailyRate?: number | null; lineTotal?: number | null }) => {
  if (line.isNoCharge !== undefined) return line.isNoCharge
  if (line.rentalType === 'SALE') return false
  if (line.isChargeable !== undefined) return line.isChargeable === false
  return Number(line.dailyRate ?? 0) === 0 && Number(line.lineTotal ?? 0) === 0
}
