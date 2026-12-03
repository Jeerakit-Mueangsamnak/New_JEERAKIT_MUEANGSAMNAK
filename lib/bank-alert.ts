/**
 * Bank alert words → amount and direction (owner 2026-12-03). The words are what the phone shows for a GSB NOW
 * message in LINE (title = the chat name, text = the message preview), forwarded by MacroDroid. Only what is
 * plainly there is read: a number with บาท / THB / ฿ that is not the balance. Anything unclear stays null and the
 * words are kept, so nothing is guessed.
 */
export type BankAlertDirection = 'IN' | 'OUT' | 'UNKNOWN'
export interface BankAlertReading {
  amount: number | null
  direction: BankAlertDirection
}

const NUMBER = String.raw`\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?`
// "500.00 บาท", "+500 THB", "฿500", "THB 500"
const AMOUNT = new RegExp(String.raw`(?:(?:฿|THB)\s*(${NUMBER}))|(?:(${NUMBER})\s*(?:บาท|THB|฿))`, 'gi')
const BALANCE = /(คงเหลือ|ยอดเงินในบัญชี|ยอดเงินที่ใช้ได้|balance|available)\s*[:：]?\s*$/i
const IN_WORDS = /(เงินเข้า|รับเงิน|รับโอน|โอนเข้า|ฝากเงิน|เงินฝาก|deposit|received|incoming)/i
const OUT_WORDS = /(เงินออก|โอนออก|ถอนเงิน|ถอน|จ่ายเงิน|ชำระเงิน|หักบัญชี|withdraw|payment|outgoing)/i

export function readBankAlert(title: string, text: string): BankAlertReading {
  const words = `${title}\n${text}`
  let amount: number | null = null
  let sign = ''
  for (const m of words.matchAll(AMOUNT)) {
    const before = words.slice(Math.max(0, (m.index ?? 0) - 25), m.index)
    if (BALANCE.test(before)) continue
    const n = Number((m[1] ?? m[2] ?? '').replace(/,/g, ''))
    if (Number.isFinite(n) && n > 0 && n < 100_000_000) {
      amount = Math.round(n * 100) / 100
      sign = /([+-])\s*$/.exec(before)?.[1] ?? ''
      break
    }
  }
  const isIn = IN_WORDS.test(words)
  const isOut = OUT_WORDS.test(words)
  const direction: BankAlertDirection =
    isIn && !isOut ? 'IN' : isOut && !isIn ? 'OUT' : sign === '+' ? 'IN' : sign === '-' ? 'OUT' : 'UNKNOWN'
  return { amount, direction }
}
