/** Simple e-mail format check (name@domain.tld, no spaces) before sending anything to Supabase Auth. */
const EMAIL_FORMAT = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

/** The e-mail as it is sent: spaces around it removed, lower case. */
export function cleanEmailInput(raw: string | null | undefined): string {
  return (raw || '').trim().toLowerCase()
}

/** Thai error for an empty or badly formed e-mail, or null when it can be sent. */
export function emailFormatError(raw: string | null | undefined): string | null {
  const email = cleanEmailInput(raw)
  if (!email) return 'กรุณากรอกอีเมลที่ใช้สมัคร'
  if (!EMAIL_FORMAT.test(email)) return 'รูปแบบอีเมลไม่ถูกต้อง เช่น name@gmail.com'
  return null
}
