'use client'
import { COMMAND_BUTTON_SIZE_CLASSES, BUTTON_FUNCTION_COLOURS } from '@/components/common/ActionButton'

import React, { useEffect, useState } from 'react'
import { CheckCircle2, AlertCircle, Loader2 } from 'lucide-react'
import { AuthLayout } from '@/features/auth/components/AuthLayout'
import { SETTINGS_HELPER, SETTINGS_INPUT, SETTINGS_LABEL } from '@/features/settings/components/settings-ui'
import { type LineInviteKind } from '@/lib/line/config'
import { postLiff, useLiff, type Liff } from '@/lib/line/use-liff'

/**
 * Invite link page (LIFF), opened in the LINE app from https://liff.line.me/<LIFF id>/bind?t=<code>&k=<kind>.
 * The person types their name (+ phone for a customer or a staff member of the list) and LINE ID; the LINE userId is never
 * typed: the server reads it from the LIFF ID token after LINE verified it.
 */

type Phase = 'loading' | 'form' | 'sending' | 'done' | 'error'

const KIND_TITLE: Record<LineInviteKind, string> = {
  STAFF: 'ยืนยันตัวตนผู้ใช้ระบบ',
  TEAM: 'ยืนยันตัวตนพนักงาน',
  CUSTOMER: 'ยืนยันตัวตนลูกค้า',
}

export default function LineBindPage() {
  const [phase, setPhase] = useState<Phase>('loading')
  const [message, setMessage] = useState('')
  const [liff, setLiff] = useState<Liff | null>(null)
  const [code, setCode] = useState('')
  const [kind, setKind] = useState<LineInviteKind>('STAFF')
  const [isFriend, setIsFriend] = useState<boolean | null>(null)
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [lineHandle, setLineHandle] = useState('')

  const opened = useLiff()

  useEffect(() => {
    if (opened.phase === 'loading') return
    if (opened.phase === 'error') {
      setMessage(opened.message)
      setPhase('error')
      return
    }
    const sdk = opened.liff
    let cancelled = false
    void (async () => {
      const params = new URLSearchParams(window.location.search)
      const t = (params.get('t') || '').trim().toUpperCase()
      const k = (params.get('k') || '').toUpperCase()
      if (!/^LINK-[A-HJ-NP-Z2-9]{10}$/.test(t)) {
        setMessage('ลิงก์ไม่ถูกต้อง กรุณาขอลิงก์ใหม่จากร้าน')
        setPhase('error')
        return
      }
      const [profile, friendship] = await Promise.all([
        sdk.getProfile().catch(() => null),
        sdk.getFriendship().catch(() => null),
      ])
      if (cancelled) return
      setLiff(sdk)
      setCode(t)
      setKind(k === 'CUSTOMER' || k === 'TEAM' ? k : 'STAFF')
      setIsFriend(friendship ? friendship.friendFlag : null)
      setName(profile?.displayName ?? '')
      setPhase('form')
    })()
    return () => {
      cancelled = true
    }
  }, [opened])

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!liff || phase === 'sending') return
    setPhase('sending')
    const body = await postLiff<{ ok: boolean; message?: string; result?: string }>(liff, '/api/line/liff-bind', {
      code,
      typedName: name,
      typedPhone: phone,
      lineHandle,
      isFriend,
    })
    setMessage(body.message || (body.ok ? 'ผูก LINE เรียบร้อย' : 'ผูก LINE ไม่สำเร็จ'))
    // a missing name / phone (or a network failure: no result) keeps the form open; anything else is final
    setPhase(body.ok ? 'done' : !body.result || body.result === 'NAME_REQUIRED' || body.result === 'PHONE_REQUIRED' ? 'form' : 'error')
  }

  return (
    <AuthLayout brandingTitle="ผูก LINE กับร้าน" brandingSubtitle="รับแจ้งเตือนและงานทาง LINE">
      <div className="w-full max-w-sm mx-auto space-y-4">
        <h1 className="text-lg font-black text-slate-900 dark:text-slate-100">{KIND_TITLE[kind]}</h1>

        {phase === 'loading' && (
          <p className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
            <Loader2 className="w-4 h-4 animate-spin" /> กำลังเปิดหน้ายืนยัน…
          </p>
        )}

        {(phase === 'form' || phase === 'sending') && (
          <form onSubmit={(e) => void submit(e)} className="space-y-3">
            <div>
              <label className={SETTINGS_LABEL} htmlFor="bind-name">
                ชื่อ-นามสกุล
              </label>
              <input id="bind-name" required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} className={SETTINGS_INPUT} />
            </div>
            {(kind === 'CUSTOMER' || kind === 'TEAM') && (
              <div>
                <label className={SETTINGS_LABEL} htmlFor="bind-phone">
                  เบอร์โทร (เบอร์ที่ให้ไว้กับร้าน)
                </label>
                <input
                  id="bind-phone"
                  required
                  inputMode="tel"
                  maxLength={30}
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  className={SETTINGS_INPUT}
                />
              </div>
            )}
            <div>
              <label className={SETTINGS_LABEL} htmlFor="bind-lineid">
                ไอดีไลน์ (ถ้ามี)
              </label>
              <input id="bind-lineid" maxLength={60} value={lineHandle} onChange={(e) => setLineHandle(e.target.value)} className={SETTINGS_INPUT} />
            </div>
            {message && <p className="text-xs text-red-700 dark:text-red-400">{message}</p>}
            {isFriend === false && <p className={SETTINGS_HELPER}>กรุณาเพิ่มเพื่อน LINE ร้านด้วย เพื่อรับข้อความแจ้งเตือน</p>}
            <button
              type="submit"
              disabled={phase === 'sending'}
              className={`${COMMAND_BUTTON_SIZE_CLASSES} w-full bg-[#06C755] hover:brightness-95 text-white flex items-center justify-center disabled:opacity-60`}
            >
              {phase === 'sending' && <Loader2 className="w-4 h-4 animate-spin" />}
              ยืนยันตัวตน
            </button>
          </form>
        )}

        {phase === 'done' && (
          <div className="space-y-3">
            <p className="flex items-start gap-2 text-sm text-emerald-700 dark:text-emerald-300">
              <CheckCircle2 className="w-5 h-5 shrink-0" /> {message}
            </p>
            {liff?.isInClient() && (
              <button type="button" onClick={() => liff.closeWindow()} className={`${COMMAND_BUTTON_SIZE_CLASSES} w-full border ${BUTTON_FUNCTION_COLOURS.cancel}`}>
                ปิดหน้านี้
              </button>
            )}
          </div>
        )}

        {phase === 'error' && (
          <p className="flex items-start gap-2 text-sm text-red-700 dark:text-red-400">
            <AlertCircle className="w-5 h-5 shrink-0" /> {message}
          </p>
        )}
      </div>
    </AuthLayout>
  )
}
