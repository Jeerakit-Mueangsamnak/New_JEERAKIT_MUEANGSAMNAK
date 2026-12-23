/**
 * Username / sign-in password rules (owner 2026-12-24). One place for the sign-up screen,
 * the server actions and the change / reset password screens, so they never disagree.
 *
 * Username: 8-20 characters, starts with a capital A-Z, then letters, digits, - _ .
 * Password (owner 2026-12-24 r3): 8-30 characters of letters, digits, - _ . with at least one
 * small letter, one capital, one digit and one of - _ . — the same as Supabase Auth >
 * Password requirements "Lowercase, uppercase letters, digits and symbols", so the two never
 * disagree (Supabase accepts more symbols; this app allows only - _ .).
 *
 * Only new sign-ups are checked against the username rule; members who signed up before it
 * keep their user name and still sign in (the sign-in screen does not check the format).
 */

export const USERNAME_MIN_LENGTH = 8
export const USERNAME_MAX_LENGTH = 20
export const PASSWORD_MIN_LENGTH = 8
export const PASSWORD_MAX_LENGTH = 30

export const USERNAME_HINT = `${USERNAME_MIN_LENGTH}-${USERNAME_MAX_LENGTH} ตัว ขึ้นต้นด้วยตัวพิมพ์ใหญ่ ใช้ได้ A-Z a-z 0-9 - _ .`
export const PASSWORD_HINT = `${PASSWORD_MIN_LENGTH}-${PASSWORD_MAX_LENGTH} ตัว ต้องมีพิมพ์เล็ก พิมพ์ใหญ่ ตัวเลข และเครื่องหมาย - _ หรือ . อย่างน้อยอย่างละ 1 ตัว`

const USERNAME_CHARS = /^[A-Za-z0-9._-]+$/
const PASSWORD_CHARS = /^[A-Za-z0-9._-]+$/

/** The user name as it is stored: spaces around it and a leading @ removed, letter case kept. */
export function cleanUsernameInput(raw: string): string {
  return (raw || '').trim().replace(/^@+/, '')
}

/** Thai error for the first rule the user name breaks, or null when it is valid. */
export function usernameError(raw: string): string | null {
  const name = cleanUsernameInput(raw)
  if (!name) return 'กรุณากรอกชื่อผู้ใช้'
  if (name.length < USERNAME_MIN_LENGTH || name.length > USERNAME_MAX_LENGTH) {
    return `ชื่อผู้ใช้ต้องมี ${USERNAME_MIN_LENGTH}-${USERNAME_MAX_LENGTH} ตัวอักษร`
  }
  if (!USERNAME_CHARS.test(name)) {
    return 'ชื่อผู้ใช้ใช้ได้เฉพาะ A-Z a-z 0-9 และ - _ . เท่านั้น'
  }
  if (!/^[A-Z]/.test(name)) return 'ชื่อผู้ใช้ต้องขึ้นต้นด้วยตัวพิมพ์ใหญ่ (A-Z)'
  return null
}

/** Thai error for the first rule the password breaks, or null when it is valid. */
export function passwordError(password: string): string | null {
  const pwd = password || ''
  if (pwd.length < PASSWORD_MIN_LENGTH || pwd.length > PASSWORD_MAX_LENGTH) {
    return `รหัสผ่านต้องมี ${PASSWORD_MIN_LENGTH}-${PASSWORD_MAX_LENGTH} ตัวอักษร`
  }
  if (!PASSWORD_CHARS.test(pwd)) {
    return 'รหัสผ่านใช้ได้เฉพาะ A-Z a-z 0-9 และ - _ . เท่านั้น'
  }
  const missing = [
    !/[a-z]/.test(pwd) && 'ตัวพิมพ์เล็ก',
    !/[A-Z]/.test(pwd) && 'ตัวพิมพ์ใหญ่',
    !/[0-9]/.test(pwd) && 'ตัวเลข',
    !/[._-]/.test(pwd) && 'เครื่องหมาย - _ หรือ .',
  ].filter(Boolean)
  if (missing.length > 0) {
    return `รหัสผ่านยังขาด ${missing.join(', ')} (ต้องมีพิมพ์เล็ก พิมพ์ใหญ่ ตัวเลข และเครื่องหมาย - _ . อย่างน้อยอย่างละ 1 ตัว)`
  }
  return null
}
