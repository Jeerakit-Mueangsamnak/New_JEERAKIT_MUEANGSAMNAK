'use client'

/**
 * ลายเซ็นลูกค้า (owner 2026-12-03): the customer signs with a finger, pen or mouse; the result is a PNG data URL
 * (transparent background, black ink) that prints on the shop form's signature box. Closes only by its buttons / Esc.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { PenLine } from 'lucide-react'
import { AppModal, AppModalBody, AppModalFooter, AppModalHeader } from '@/components/common/AppModal'
import { ActionButton } from '@/components/common/ActionButton'

export interface SignaturePadProps {
  isOpen: boolean
  onClose: () => void
  /** PNG data URL, or null when the signature was removed. */
  onSave: (signature: string | null) => void
  /** The signature already given: เซ็นใหม่ starts blank, ลบลายเซ็น removes it. */
  value?: string | null
  title?: string
}

const WIDTH = 600
const HEIGHT = 220

export function SignaturePad({ isOpen, onClose, onSave, value, title = 'ลายเซ็นลูกค้า' }: SignaturePadProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const drawing = useRef(false)
  const last = useRef<{ x: number; y: number } | null>(null)
  const [hasInk, setHasInk] = useState(false)

  const clear = useCallback(() => {
    const c = canvasRef.current
    c?.getContext('2d')?.clearRect(0, 0, c.width, c.height)
    setHasInk(false)
  }, [])

  useEffect(() => {
    if (isOpen) requestAnimationFrame(clear)
  }, [isOpen, clear])

  const point = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const c = e.currentTarget
    const r = c.getBoundingClientRect()
    return { x: ((e.clientX - r.left) / r.width) * c.width, y: ((e.clientY - r.top) / r.height) * c.height }
  }

  const start = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    drawing.current = true
    last.current = point(e)
    const ctx = e.currentTarget.getContext('2d')
    if (ctx && last.current) {
      ctx.fillStyle = '#000'
      ctx.beginPath()
      ctx.arc(last.current.x, last.current.y, 1.4, 0, Math.PI * 2)
      ctx.fill()
      setHasInk(true)
    }
  }

  const move = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current || !last.current) return
    const ctx = e.currentTarget.getContext('2d')
    if (!ctx) return
    const p = point(e)
    ctx.strokeStyle = '#000'
    ctx.lineWidth = 2.8
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.beginPath()
    ctx.moveTo(last.current.x, last.current.y)
    ctx.lineTo(p.x, p.y)
    ctx.stroke()
    last.current = p
    setHasInk(true)
  }

  const end = () => {
    drawing.current = false
    last.current = null
  }

  const save = () => {
    const c = canvasRef.current
    if (!c || !hasInk) return
    onSave(c.toDataURL('image/png'))
    onClose()
  }

  return (
    <AppModal isOpen={isOpen} onClose={onClose} size="lg">
      <AppModalHeader title={title} icon={<PenLine className="w-4 h-4" />} onClose={onClose} />
      <AppModalBody>
        <canvas
          ref={canvasRef}
          width={WIDTH}
          height={HEIGHT}
          aria-label={title}
          onPointerDown={start}
          onPointerMove={move}
          onPointerUp={end}
          onPointerCancel={end}
          onPointerLeave={end}
          className="block w-full touch-none rounded-lg border-2 border-dashed border-slate-300 dark:border-slate-600 bg-white cursor-crosshair"
          style={{ aspectRatio: `${WIDTH} / ${HEIGHT}` }}
        />
      </AppModalBody>
      <AppModalFooter>
        {value && (
          <ActionButton
            variant="danger"
            onClick={() => {
              onSave(null)
              onClose()
            }}
          >
            ลบลายเซ็น
          </ActionButton>
        )}
        <ActionButton variant="clear" onClick={clear} disabled={!hasInk}>
          ล้าง
        </ActionButton>
        <ActionButton variant="cancel" onClick={onClose}>
          ยกเลิก
        </ActionButton>
        <ActionButton variant="primary" onClick={save} disabled={!hasInk}>
          บันทึกลายเซ็น
        </ActionButton>
      </AppModalFooter>
    </AppModal>
  )
}
