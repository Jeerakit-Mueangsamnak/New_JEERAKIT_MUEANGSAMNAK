'use client'
import React, { useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'

/**
 * Photos a staff member sent with a job step from the LINE job form (owner 2026-11-13). They sit in the
 * private bucket job-photos; links are signed for 10 minutes (read needs the appointments menu).
 * Also the pictures a person sent in the LINE chat (owner 2026-12-03): bucket payment-slips, label รูปจาก LINE.
 */
const JOB_PHOTO_BUCKET = 'job-photos'

export function JobPhotoThumbs({ paths, bucket = JOB_PHOTO_BUCKET, label = 'รูปจากพนักงาน', size = 'w-10 h-10' }: { paths: string[]; bucket?: string; label?: string; size?: string }) {
  const [urls, setUrls] = useState<string[]>([])
  const key = paths.join('|')
  useEffect(() => {
    let alive = true
    const list = key ? key.split('|') : []
    if (!list.length) return
    createClient()
      .storage.from(bucket)
      .createSignedUrls(list, 600)
      .then(({ data }) => {
        if (alive) setUrls((data ?? []).map((d) => d.signedUrl).filter((u): u is string => !!u))
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [key, bucket])
  if (!urls.length) return null
  return (
    <div className="flex gap-1.5 flex-wrap pt-0.5">
      {urls.map((url, i) => (
        <a key={url} href={url} target="_blank" rel="noreferrer" aria-label={`${label} ${i + 1}`}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={url} alt={`${label} ${i + 1}`} className={`${size} object-cover rounded-lg border border-slate-200 dark:border-slate-700`} />
        </a>
      ))}
    </div>
  )
}
