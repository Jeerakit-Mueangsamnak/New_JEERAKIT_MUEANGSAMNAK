'use client'

/**
 * Header cart icon (owner 2026-11-09), left of the lock icon.
 * - A bill cart is held on this device (CART_CHANGED_EVENT): the icon blinks red.
 * - No cart: the icon is shown but cannot be pressed.
 * - One tap (owner 2026-12-13): back to the POS with the held cart, as it was left. No X / clear here;
 *   the cart is cleared from the POS page itself.
 */
import React, { useCallback, useEffect, useState } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { ShoppingCart } from 'lucide-react'
import { HEADER_ICON_BUTTON_CLASSES, HEADER_ICON_BUTTON_IDLE_CLASSES } from '@/components/common/ActionButton'
import { useAuth } from '@/features/auth/contexts/AuthContext'
import { CART_CHANGED_EVENT, loadHeldCart } from '@/features/pos/services/cart-storage'

export function HeldCartButton() {
  const router = useRouter()
  const pathname = usePathname()
  const { user } = useAuth()
  const [held, setHeld] = useState(false)

  const refresh = useCallback(() => setHeld(Boolean(loadHeldCart(user?.id))), [user?.id])

  // Changes from this tab (event), other tabs (storage) and every menu change.
  useEffect(() => {
    refresh()
    window.addEventListener(CART_CHANGED_EVENT, refresh)
    window.addEventListener('storage', refresh)
    return () => {
      window.removeEventListener(CART_CHANGED_EVENT, refresh)
      window.removeEventListener('storage', refresh)
    }
  }, [refresh, pathname])

  return (
    <button
      type="button"
      onClick={() => held && router.push('/pos')}
      disabled={!held}
      aria-label={held ? 'ตะกร้าสินค้าที่ค้างไว้' : 'ไม่มีตะกร้าสินค้าค้างไว้'}
      title={held ? 'ตะกร้าค้างไว้: แตะเพื่อกลับไปหน้า POS' : 'ไม่มีตะกร้าสินค้าค้างไว้'}
      className={`${HEADER_ICON_BUTTON_CLASSES} ${HEADER_ICON_BUTTON_IDLE_CLASSES} disabled:opacity-40 disabled:cursor-not-allowed`}
      data-testid="held-cart-button"
    >
      <ShoppingCart className={`w-4 h-4 ${held ? 'text-red-600 dark:text-red-400 animate-pulse' : ''}`} />
      {held && <span className="absolute top-1 right-1 w-2 h-2 rounded-full bg-red-600 animate-pulse" aria-hidden="true" />}
    </button>
  )
}
