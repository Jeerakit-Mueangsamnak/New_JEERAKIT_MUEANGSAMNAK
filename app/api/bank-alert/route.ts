import { timingSafeEqual } from 'node:crypto'
import { readBankAlert } from '@/lib/bank-alert'
import { createAdminClient } from '@/lib/supabase/admin'

/**
 * Bank alerts from the shop's Android phone (owner 2026-12-03): MacroDroid sends each GSB NOW notification here
 * (POST, Bearer BANK_ALERT_SECRET, JSON {"title","text"} or the words as plain text). Off unless the server has
 * the secret. Saved for สลิปรอตรวจ to show "เงินเข้าแล้ว"; nothing is approved from here.
 */
export const dynamic = 'force-dynamic'

const MAX_BYTES = 8 * 1024

function authorized(header: string | null, secret: string): boolean {
  const given = Buffer.from(header?.replace(/^Bearer\s+/i, '').trim() ?? '')
  const expected = Buffer.from(secret)
  return given.length === expected.length && timingSafeEqual(given, expected)
}

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '')

export async function POST(request: Request): Promise<Response> {
  const secret = process.env.BANK_ALERT_SECRET
  if (!secret || secret.length < 32) return Response.json({ ok: false, error: 'BANK_ALERT_DISABLED' }, { status: 503 })
  if (!authorized(request.headers.get('authorization'), secret)) return Response.json({ ok: false, error: 'UNAUTHORIZED' }, { status: 401 })

  const raw = await request.text()
  if (raw.length > MAX_BYTES) return Response.json({ ok: false, error: 'TOO_LARGE' }, { status: 413 })
  let title = ''
  let body = ''
  try {
    const json = JSON.parse(raw) as Record<string, unknown>
    title = text(json.title, 200)
    body = text(json.text, 2000)
  } catch {
    body = raw.slice(0, 2000)
  }
  if (!body.trim()) return Response.json({ ok: false, error: 'EMPTY' }, { status: 400 })

  const reading = readBankAlert(title, body)
  try {
    const { data, error } = await createAdminClient().rpc('bank_alert_save', {
      p_title: title,
      p_body: body,
      p_amount: reading.amount,
      p_direction: reading.direction,
    })
    if (error) return Response.json({ ok: false, error: 'SAVE_FAILED' }, { status: 500 })
    const r = (data ?? {}) as { result?: string }
    return Response.json({ ok: true, result: r.result ?? 'OK', amount: reading.amount, direction: reading.direction })
  } catch {
    return Response.json({ ok: false, error: 'SAVE_FAILED' }, { status: 500 })
  }
}
