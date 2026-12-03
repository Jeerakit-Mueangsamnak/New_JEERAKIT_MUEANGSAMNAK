import { RICH_MENU_IMAGE, RICH_MENU_ROW_HEIGHT, RICH_MENU_WIDTH, richMenuGrid, type RichMenuKind } from './rich-menu'

/**
 * Draws a chat menu picture in the browser (owner 2026-12-03: a text and a picture per cell). The look follows
 * scripts/generate-rich-menu-images.mjs (the built-in pictures): the menu colour, a white edge around every cell and the
 * name in white bold. A cell with a picture shows the picture over the whole cell and the name on a dark band at the
 * bottom. Browser only (canvas); the result goes to Storage as a JPEG of at most 1 MB (LINE's limit).
 */
export interface RichMenuCellDesign {
  label: string
  /** a picture address (shop-images/richmenu/…) or a data URL picked just now; null = no picture */
  image: string | null
}

const FONT = '"Leelawadee UI", Tahoma, "Noto Sans Thai", "Segoe UI", sans-serif'
const EDGE = 'rgba(255,255,255,0.55)'
const EDGE_WIDTH = 6
const SIDE_PADDING = 90

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    // the shop's public bucket allows any site to read; without this the canvas could not be saved
    if (!src.startsWith('data:')) img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('IMAGE_LOAD'))
    img.src = src
  })
}

/** Thai has no spaces between words: break on words when the browser can, else on letters. */
function wrap(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const Seg = (Intl as unknown as { Segmenter?: new (l: string, o: { granularity: 'word' }) => { segment(t: string): Iterable<{ segment: string }> } }).Segmenter
  const parts = Seg ? Array.from(new Seg('th', { granularity: 'word' }).segment(text), (s) => s.segment) : Array.from(text)
  const lines: string[] = []
  let line = ''
  for (const part of parts) {
    const next = line + part
    if (line && ctx.measureText(next).width > maxWidth) {
      lines.push(line.trim())
      line = part.trimStart()
    } else {
      line = next
    }
  }
  if (line.trim()) lines.push(line.trim())
  return lines
}

/** Draws the whole menu into `canvas` at LINE's size (2500 wide, 843 per row). */
export async function drawRichMenu(canvas: HTMLCanvasElement, kind: RichMenuKind, cells: readonly RichMenuCellDesign[]): Promise<void> {
  const grid = richMenuGrid(kind)
  const width = RICH_MENU_WIDTH
  const height = RICH_MENU_ROW_HEIGHT * grid.rows
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('CANVAS')
  await document.fonts?.ready
  const images = await Promise.all(cells.map((c) => (c.image ? loadImage(c.image).catch(() => null) : Promise.resolve(null))))

  ctx.fillStyle = grid.colour
  ctx.fillRect(0, 0, width, height)
  const cellW = Math.floor(width / grid.cols)
  // same sizes as scripts/generate-rich-menu-images.mjs (4 across = the customer menu, owner 2026-12-04)
  const baseSize = grid.cols >= 4 ? 96 : grid.cols === 3 ? 118 : 138
  const sidePadding = grid.cols >= 4 ? 50 : SIDE_PADDING

  cells.forEach((cell, i) => {
    const col = i % grid.cols
    const x = col * cellW
    const y = Math.floor(i / grid.cols) * RICH_MENU_ROW_HEIGHT
    const w = col === grid.cols - 1 ? width - x : cellW
    const h = RICH_MENU_ROW_HEIGHT
    const img = images[i]
    ctx.save()
    ctx.beginPath()
    ctx.rect(x, y, w, h)
    ctx.clip()
    if (img) {
      // the picture covers the cell (cut evenly on the long side)
      const scale = Math.max(w / img.naturalWidth, h / img.naturalHeight)
      const sw = w / scale
      const sh = h / scale
      ctx.drawImage(img, (img.naturalWidth - sw) / 2, (img.naturalHeight - sh) / 2, sw, sh, x, y, w, h)
    }
    const label = cell.label.trim()
    if (label) {
      const size = img ? Math.round(baseSize * 0.8) : baseSize
      ctx.font = `700 ${size}px ${FONT}`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      const lines = wrap(ctx, label, w - sidePadding * 2)
      const lineH = size * 1.25
      const blockH = lines.length * lineH
      let top: number
      if (img) {
        const band = blockH + 70
        ctx.fillStyle = 'rgba(0,0,0,0.55)'
        ctx.fillRect(x, y + h - band, w, band)
        top = y + h - band + 35
      } else {
        top = y + (h - blockH) / 2
      }
      ctx.fillStyle = '#ffffff'
      lines.forEach((ln, k) => ctx.fillText(ln, x + w / 2, top + lineH * (k + 0.5)))
    }
    ctx.restore()
    ctx.strokeStyle = EDGE
    ctx.lineWidth = EDGE_WIDTH
    ctx.strokeRect(x + EDGE_WIDTH / 2, y + EDGE_WIDTH / 2, w - EDGE_WIDTH, h - EDGE_WIDTH)
  })
}

const toBlob = (canvas: HTMLCanvasElement, quality: number) =>
  new Promise<Blob | null>((resolve) => canvas.toBlob((b) => resolve(b), 'image/jpeg', quality))

/** The menu as a JPEG LINE accepts (at most 1 MB: lower quality until it fits). */
export async function richMenuJpeg(kind: RichMenuKind, cells: readonly RichMenuCellDesign[]): Promise<Blob> {
  const canvas = document.createElement('canvas')
  await drawRichMenu(canvas, kind, cells)
  for (const q of [0.9, 0.82, 0.74, 0.66, 0.58, 0.5]) {
    const blob = await toBlob(canvas, q)
    if (blob && blob.size <= RICH_MENU_IMAGE.maxBytes) return blob
  }
  throw new Error('รูปเมนูใหญ่เกิน 1 MB ลองใช้รูปที่มีรายละเอียดน้อยลง')
}
