import { describe, expect, it } from 'vitest'
import { parseEmailLinkHash } from '@/features/auth/services/email-link-hash'

describe('e-mail link fragment (implicit flow, any browser / Gmail app)', () => {
  it('reads the session Supabase returns for a reset link', () => {
    expect(
      parseEmailLinkHash('#access_token=at1&expires_in=3600&refresh_token=rt1&token_type=bearer&type=recovery')
    ).toEqual({ kind: 'session', accessToken: 'at1', refreshToken: 'rt1', type: 'recovery' })
  })

  it('reads a confirmed sign-up', () => {
    expect(parseEmailLinkHash('#access_token=a&refresh_token=r&type=signup')).toMatchObject({ kind: 'session', type: 'signup' })
  })

  it('reads an expired or used link as an error', () => {
    expect(parseEmailLinkHash('#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid')).toEqual({
      kind: 'error',
      code: 'otp_expired',
    })
  })

  it('nothing usable is none', () => {
    expect(parseEmailLinkHash('')).toEqual({ kind: 'none' })
    expect(parseEmailLinkHash(null)).toEqual({ kind: 'none' })
    expect(parseEmailLinkHash('#access_token=only')).toEqual({ kind: 'none' })
    expect(parseEmailLinkHash('#section-2')).toEqual({ kind: 'none' })
  })
})
