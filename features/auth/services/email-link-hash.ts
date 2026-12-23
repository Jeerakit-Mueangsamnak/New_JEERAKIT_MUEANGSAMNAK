/**
 * E-mail links (sign-up confirmation, password reset) are sent with the implicit flow
 * (app/actions/auth.ts), so they work when opened in another browser, another device or the
 * Gmail app. Supabase then returns to /auth/callback with the result in the URL fragment
 * (#access_token=...&refresh_token=...&type=recovery, or #error=...&error_code=otp_expired),
 * which the server never sees; the browser keeps it across the callback's redirect and the
 * target page reads it here. The link itself stays single use with Supabase's own expiry.
 */

export type EmailLinkHash =
  | { kind: 'session'; accessToken: string; refreshToken: string; type: string }
  | { kind: 'error'; code: string }
  | { kind: 'none' }

export function parseEmailLinkHash(hash: string | null | undefined): EmailLinkHash {
  const raw = (hash || '').replace(/^#/, '')
  if (!raw) return { kind: 'none' }
  const params = new URLSearchParams(raw)
  if (params.get('error') || params.get('error_code') || params.get('error_description')) {
    return { kind: 'error', code: params.get('error_code') || params.get('error') || 'unknown' }
  }
  const accessToken = params.get('access_token')
  const refreshToken = params.get('refresh_token')
  if (accessToken && refreshToken) {
    return { kind: 'session', accessToken, refreshToken, type: params.get('type') || '' }
  }
  return { kind: 'none' }
}

/** Removes the fragment from the address bar so the tokens are not kept in history or shared. */
export function clearUrlHash(): void {
  if (typeof window === 'undefined' || !window.location.hash) return
  const url = window.location.pathname + window.location.search
  window.history.replaceState(window.history.state, '', url)
}
