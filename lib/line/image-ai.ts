import 'server-only'
import { EXPENSE_CATEGORIES } from '@/features/finance/expense-categories'

/**
 * Reads a picture someone sent to the shop's LINE (owner 2026-12-03) with Google Gemini (the shop's own API key; the
 * free tier is enough for a shop). It only suggests: what the picture is (a transfer slip, a bill / receipt, or anything
 * else such as a house plan) and the numbers on it. Money is still saved by a person: a member approves a slip, the
 * owner presses บันทึก. No key, a refusal, a full quota or an unreadable answer = null, and the chat asks with buttons.
 *
 * Settings (server only, never in the browser): GEMINI_API_KEY; GEMINI_MODEL (default gemini-flash-latest, Google's
 * name for its newest Flash model).
 * https://ai.google.dev/gemini-api/docs/image-understanding · https://ai.google.dev/gemini-api/docs/structured-output
 */

export type ImageKind = 'SLIP' | 'RECEIPT' | 'OTHER'
export interface ImageReading {
  type: ImageKind
  /** baht, 2 decimals; null when not read for sure */
  amount: number | null
  /** YYYY-MM-DD (Christian year) */
  date: string | null
  bank: string | null
  ref: string | null
  /** for a receipt: did the shop pay (EXPENSE) or receive (INCOME) */
  direction: 'INCOME' | 'EXPENSE' | null
  /** for an expense: one of EXPENSE_CATEGORIES */
  category: string | null
  /** a short Thai description of a receipt */
  title: string | null
}

const API = 'https://generativelanguage.googleapis.com/v1beta/models'
const TIMEOUT_MS = 15_000
const CATEGORY_CODES = EXPENSE_CATEGORIES.map((c) => c.code)

const PROMPT = [
  'This picture was sent to the LINE chat of a Thai shop that sells and rents steel formwork and scaffolding.',
  'Say what it is: SLIP = a Thai bank / PromptPay money transfer slip (e-slip); RECEIPT = a bill, receipt, invoice or tax',
  'invoice for buying or selling something; OTHER = anything else (house plan, building site, product photo, screenshot...).',
  'For SLIP read: amount (THB, the money transferred), date (YYYY-MM-DD, Christian year: subtract 543 from a Buddhist year),',
  'bank (the sending bank) and ref (the transaction reference).',
  'For RECEIPT read: amount (the grand total in THB), date, direction (EXPENSE when the shop paid for something, INCOME when',
  `the shop received money), category for an EXPENSE (one of ${CATEGORY_CODES.join(', ')}) and title (what it was for, in Thai,`,
  'at most 60 characters).',
  'Use null for anything you cannot read for sure. Never guess a number.',
].join(' ')

const SCHEMA = {
  type: 'OBJECT',
  properties: {
    type: { type: 'STRING', enum: ['SLIP', 'RECEIPT', 'OTHER'] },
    amount: { type: 'NUMBER', nullable: true },
    date: { type: 'STRING', nullable: true },
    bank: { type: 'STRING', nullable: true },
    ref: { type: 'STRING', nullable: true },
    direction: { type: 'STRING', enum: ['INCOME', 'EXPENSE'], nullable: true },
    category: { type: 'STRING', enum: CATEGORY_CODES, nullable: true },
    title: { type: 'STRING', nullable: true },
  },
  required: ['type'],
}

type FetchLike = (input: string, init: RequestInit) => Promise<Response>

export function imageAiKey(env: Record<string, string | undefined> = process.env): string | null {
  const key = (env.GEMINI_API_KEY ?? '').trim()
  return key ? key : null
}

function base64(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

const text = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null)

/** Keeps only what is safe to show and use; anything odd becomes null (and a broken answer = null). */
export function cleanReading(raw: unknown): ImageReading | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (r.type !== 'SLIP' && r.type !== 'RECEIPT' && r.type !== 'OTHER') return null
  const amount = typeof r.amount === 'number' && Number.isFinite(r.amount) && r.amount > 0 && r.amount <= 99_999_999 ? Math.round(r.amount * 100) / 100 : null
  const date = typeof r.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.date) ? r.date : null
  const direction = r.direction === 'INCOME' || r.direction === 'EXPENSE' ? r.direction : null
  const category = typeof r.category === 'string' && CATEGORY_CODES.includes(r.category) ? r.category : null
  return { type: r.type, amount, date, bank: text(r.bank, 60), ref: text(r.ref, 60), direction, category, title: text(r.title, 60) }
}

export async function readImage(
  image: { bytes: Uint8Array; contentType: string },
  opts: { env?: Record<string, string | undefined>; fetchImpl?: FetchLike } = {},
): Promise<ImageReading | null> {
  const env = opts.env ?? process.env
  const key = imageAiKey(env)
  if (!key) return null
  const model = (env.GEMINI_MODEL ?? '').trim() || 'gemini-flash-latest'
  if (!/^[a-z0-9.-]{3,60}$/.test(model)) return null
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    const res = await (opts.fetchImpl ?? fetch)(`${API}/${model}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        contents: [{ parts: [{ inline_data: { mime_type: image.contentType, data: base64(image.bytes) } }, { text: PROMPT }] }],
        generationConfig: { temperature: 0, responseMimeType: 'application/json', responseSchema: SCHEMA },
      }),
      signal: controller.signal,
    })
    if (!res.ok) return null
    const body = (await res.json()) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> }
    const answer = body.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? ''
    return cleanReading(JSON.parse(answer))
  } catch {
    // never echo the request: it holds the key and the customer's picture
    return null
  } finally {
    clearTimeout(timer)
  }
}
