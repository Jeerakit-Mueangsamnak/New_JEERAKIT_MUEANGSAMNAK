import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readBankAlert } from '@/lib/bank-alert'
import { isPublicRoute } from '@/features/auth/services/public-routes'

const rpc = vi.fn()
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ rpc }) }))

describe('readBankAlert', () => {
  it('reads a real GSB NOW alert (owner 2026-12-03): the amount, not the balance', () => {
    const text = 'เงินเข้า: มีการฝาก/โอนเงิน 1.00 บาท จากบัญชี KTBA 0098XXXX7700 เข้าบัญชี GSBA 0204XXXX1020 วันที่ 03 ธ.ค. 2569 เวลา 07:13 น. คงเหลือ 1.00 บาท'
    expect(readBankAlert('GSB NOW', text)).toEqual({ amount: 1, direction: 'IN' })
    expect(readBankAlert('GSB NOW', text.replace('1.00 บาท จาก', '12,500.50 บาท จาก'))).toEqual({ amount: 12500.5, direction: 'IN' })
  })
  it('reads money in with บาท, commas and decimals', () => {
    expect(readBankAlert('GSB NOW', 'เงินเข้า 1,250.50 บาท บัญชี 0234XXXX5678')).toEqual({ amount: 1250.5, direction: 'IN' })
  })
  it('skips the balance and keeps the transfer amount', () => {
    expect(readBankAlert('GSB NOW', 'ยอดเงินคงเหลือ 9,999.00 บาท รับโอน 500.00 บาท')).toEqual({ amount: 500, direction: 'IN' })
    expect(readBankAlert('GSB NOW', 'รับโอน 500.00 บาท คงเหลือ 9,999.00 บาท').amount).toBe(500)
  })
  it('reads ฿ / THB and the +/- sign when no words say the direction', () => {
    expect(readBankAlert('', '฿300')).toEqual({ amount: 300, direction: 'UNKNOWN' })
    expect(readBankAlert('', 'บัญชี 0234XXXX5678 +750.25 THB')).toEqual({ amount: 750.25, direction: 'IN' })
    expect(readBankAlert('', '-120 บาท')).toEqual({ amount: 120, direction: 'OUT' })
  })
  it('money out, and no amount when none is written', () => {
    expect(readBankAlert('GSB NOW', 'เงินออก 200 บาท')).toEqual({ amount: 200, direction: 'OUT' })
    expect(readBankAlert('GSB NOW', 'แจ้งเตือนเงินเข้า')).toEqual({ amount: null, direction: 'IN' })
  })
})

describe('POST /api/bank-alert', () => {
  const SECRET = 'x'.repeat(40)
  const post = async (body: string, auth?: string) => {
    const { POST } = await import('@/app/api/bank-alert/route')
    return POST(new Request('http://x/api/bank-alert', { method: 'POST', body, headers: auth ? { authorization: auth } : {} }))
  }
  beforeEach(() => {
    rpc.mockReset()
    rpc.mockResolvedValue({ data: { result: 'OK' }, error: null })
  })
  afterEach(() => vi.unstubAllEnvs())

  it('is public as an API route only by its exact path', () => {
    expect(isPublicRoute('/api/bank-alert')).toBe(true)
    expect(isPublicRoute('/api/bank-alert/x')).toBe(false)
  })
  it('is off without a long secret, and refuses a wrong one', async () => {
    vi.stubEnv('BANK_ALERT_SECRET', 'short')
    expect((await post('{}', 'Bearer short')).status).toBe(503)
    vi.stubEnv('BANK_ALERT_SECRET', SECRET)
    expect((await post('{"text":"เงินเข้า 1 บาท"}', 'Bearer wrong')).status).toBe(401)
    expect((await post('{"text":"เงินเข้า 1 บาท"}')).status).toBe(401)
    expect(rpc).not.toHaveBeenCalled()
  })
  it('saves JSON title/text with what was read', async () => {
    vi.stubEnv('BANK_ALERT_SECRET', SECRET)
    const r = await post(JSON.stringify({ title: 'GSB NOW', text: 'เงินเข้า 500.00 บาท' }), `Bearer ${SECRET}`)
    expect(r.status).toBe(200)
    expect(rpc).toHaveBeenCalledWith('bank_alert_save', { p_title: 'GSB NOW', p_body: 'เงินเข้า 500.00 บาท', p_amount: 500, p_direction: 'IN' })
    expect(await r.json()).toMatchObject({ ok: true, result: 'OK', amount: 500, direction: 'IN' })
  })
  it('takes plain words too, and refuses an empty or oversized body', async () => {
    vi.stubEnv('BANK_ALERT_SECRET', SECRET)
    expect((await post('รับโอน 99 บาท', `Bearer ${SECRET}`)).status).toBe(200)
    expect(rpc).toHaveBeenLastCalledWith('bank_alert_save', { p_title: '', p_body: 'รับโอน 99 บาท', p_amount: 99, p_direction: 'IN' })
    expect((await post('{"text":"  "}', `Bearer ${SECRET}`)).status).toBe(400)
    expect((await post('ก'.repeat(9000), `Bearer ${SECRET}`)).status).toBe(413)
  })
  it('a database error is a 500 without details', async () => {
    vi.stubEnv('BANK_ALERT_SECRET', SECRET)
    rpc.mockResolvedValue({ data: null, error: { message: 'boom' } })
    const r = await post('{"text":"เงินเข้า 5 บาท"}', `Bearer ${SECRET}`)
    expect(r.status).toBe(500)
    expect(await r.json()).toEqual({ ok: false, error: 'SAVE_FAILED' })
  })
})
