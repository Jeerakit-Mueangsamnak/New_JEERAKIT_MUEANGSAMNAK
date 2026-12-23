import { describe, expect, it } from 'vitest'
import { cleanEmailInput, emailFormatError } from '@/features/auth/services/email-format'

describe('verify-email resend: email format check', () => {
  it('accepts a normal address and cleans spaces / case', () => {
    expect(emailFormatError('  Somchai1507@Gmail.com ')).toBeNull()
    expect(cleanEmailInput('  Somchai1507@Gmail.com ')).toBe('somchai1507@gmail.com')
  })

  it('refuses empty input', () => {
    expect(emailFormatError('')).toBe('กรุณากรอกอีเมลที่ใช้สมัคร')
    expect(emailFormatError('   ')).toBe('กรุณากรอกอีเมลที่ใช้สมัคร')
    expect(emailFormatError(null)).toBe('กรุณากรอกอีเมลที่ใช้สมัคร')
  })

  it('refuses a user name or a broken address', () => {
    for (const bad of ['aalatae_', 'name@gmail', 'name@@gmail.com', 'na me@gmail.com', '@gmail.com', 'name@.c']) {
      expect(emailFormatError(bad)).toBe('รูปแบบอีเมลไม่ถูกต้อง เช่น name@gmail.com')
    }
  })
})
