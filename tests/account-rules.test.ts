import { describe, expect, it } from 'vitest'
import { cleanUsernameInput, passwordError, usernameError } from '@/features/auth/services/account-rules'

describe('username rule (owner 2026-12-24)', () => {
  it('accepts 8-20 characters starting with a capital, with digits and - _ .', () => {
    expect(usernameError('Somchai1')).toBeNull()
    expect(usernameError('Somchai_pos.2-a')).toBeNull()
    expect(usernameError('A'.repeat(20))).toBeNull()
    expect(usernameError('  @Somchai_pos  ')).toBeNull()
  })

  it('refuses a name that is too short or too long', () => {
    expect(usernameError('Somchai')).toMatch(/8-20/)
    expect(usernameError('A'.repeat(21))).toMatch(/8-20/)
  })

  it('refuses a name that does not start with a capital', () => {
    expect(usernameError('somchai_pos')).toMatch(/ตัวพิมพ์ใหญ่/)
    expect(usernameError('1Somchai_pos')).toMatch(/ตัวพิมพ์ใหญ่/)
    expect(usernameError('_Somchai_pos')).toMatch(/ตัวพิมพ์ใหญ่/)
  })

  it('refuses Thai letters, spaces and other symbols', () => {
    expect(usernameError('Somchaiสมชาย')).toMatch(/เฉพาะ/)
    expect(usernameError('Somchai pos')).toMatch(/เฉพาะ/)
    expect(usernameError('Somchai@pos')).toMatch(/เฉพาะ/)
  })

  it('keeps the letter case when cleaning the input', () => {
    expect(cleanUsernameInput('  @Somchai_Pos ')).toBe('Somchai_Pos')
  })
})

describe('password rule (owner 2026-12-24 r3, = Supabase "lower, upper, digits and symbols")', () => {
  it('accepts 8-30 characters with a small letter, a capital, a digit and one of - _ .', () => {
    expect(passwordError('Abcdef_1')).toBeNull()
    expect(passwordError('Pass_word-1.x')).toBeNull()
    expect(passwordError('Aalatae_123456789')).toBeNull()
    expect(passwordError('Aa1.' + 'x'.repeat(26))).toBeNull()
  })

  it('refuses a password that is too short or too long', () => {
    expect(passwordError('Abc_1')).toMatch(/8-30/)
    expect(passwordError('Aa1.' + 'x'.repeat(27))).toMatch(/8-30/)
  })

  it('needs a small letter, a capital, a digit and a symbol', () => {
    expect(passwordError('Abcdefg1')).toMatch(/ยังขาด เครื่องหมาย - _ หรือ \. \(/)
    expect(passwordError('ABCDEF_1')).toMatch(/ยังขาด ตัวพิมพ์เล็ก \(/)
    expect(passwordError('abcdefg_1')).toMatch(/ยังขาด ตัวพิมพ์ใหญ่ \(/)
    expect(passwordError('Abcdefg_')).toMatch(/ยังขาด ตัวเลข \(/)
    expect(passwordError('ABCDEFG1')).toMatch(/ยังขาด ตัวพิมพ์เล็ก, เครื่องหมาย - _ หรือ \./)
  })

  it('refuses characters other than A-Z a-z 0-9 - _ .', () => {
    expect(passwordError('Abcdef_1!')).toMatch(/เฉพาะ/)
    expect(passwordError('Abc_ efg1')).toMatch(/เฉพาะ/)
    expect(passwordError('Abcdef_1ก')).toMatch(/เฉพาะ/)
  })
})
