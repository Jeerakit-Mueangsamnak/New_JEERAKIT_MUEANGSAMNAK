/**
 * Links to the forms that open inside LINE (LIFF, owner 2026-11-13). One LIFF app whose endpoint is
 * <site>/liff; LINE adds the path after the LIFF id: https://liff.line.me/<id>/bind → <site>/liff/bind.
 * No LIFF id = no link (the screens say the form is not set up yet).
 */
export type LiffForm = 'bind' | 'job' | 'finance' | 'register' | 'pay'

export function liffUrl(form: LiffForm, params: Record<string, string> = {}, liffId: string | undefined = process.env.NEXT_PUBLIC_LIFF_ID): string | null {
  const id = (liffId || '').trim()
  if (!id) return null
  const query = new URLSearchParams(params).toString()
  return `https://liff.line.me/${encodeURIComponent(id)}/${form}${query ? `?${query}` : ''}`
}

/**
 * ชำระเงิน / แนบสลิป (owner 2026-11-25, reminders 2026-12-09): the two buttons to one bill's own pay form, shared by
 * the bill card sent from the bills screen and the automatic customer reminders. No LIFF id = no buttons.
 */
export function billPayButtons(billId: string, liffId?: string): Array<{ label: string; uri: string; primary?: boolean }> {
  const pay = liffUrl('pay', { bill: billId }, liffId)
  const slip = liffUrl('pay', { bill: billId, tab: 'slip' }, liffId)
  if (!pay || !slip) return []
  return [
    { label: 'ชำระเงิน / ดู QR', uri: pay, primary: true },
    { label: 'แนบสลิป', uri: slip },
  ]
}
