import { type LineMessage } from './types'

/** Limits from the LINE Messaging API reference; the database checks the same (_line_messages_valid). */
export const LINE_LIMITS = {
  messagesPerRequest: 5,
  textLength: 5000,
  altTextLength: 400,
  buttonsTextLength: 160,
  buttonsActions: 4,
  actionLabelLength: 20,
  postbackDataLength: 300,
  flexBytes: 30_000,
  quickReplyItems: 13,
} as const

export class LineMessageError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LineMessageError'
  }
}

/** LINE: an image message link is https and at most 2000 characters */
const LINE_IMAGE_URL_MAX = 2000

function isText(v: unknown, max: number): v is string {
  return typeof v === 'string' && v.trim() !== '' && v.length <= max
}

/** Throws LineMessageError when a message would be refused by LINE or by the outbox. */
export function assertValidMessages(messages: unknown): asserts messages is LineMessage[] {
  if (!Array.isArray(messages) || messages.length < 1 || messages.length > LINE_LIMITS.messagesPerRequest) {
    throw new LineMessageError('LINE_MESSAGE_COUNT')
  }
  for (const m of messages as Array<Record<string, unknown>>) {
    if (!m || typeof m !== 'object') throw new LineMessageError('LINE_MESSAGE_SHAPE')
    if (m.quickReply !== undefined) assertQuickReply(m.quickReply)
    if (m.type === 'text') {
      if (!isText(m.text, LINE_LIMITS.textLength)) throw new LineMessageError('LINE_TEXT_INVALID')
      continue
    }
    if (m.type === 'image') {
      const link = (v: unknown) => typeof v === 'string' && /^https:\/\//.test(v) && v.length <= LINE_IMAGE_URL_MAX
      if (!link(m.originalContentUrl) || !link(m.previewImageUrl)) throw new LineMessageError('LINE_IMAGE_INVALID')
      continue
    }
    if (m.type === 'template') {
      const t = m.template as { type?: unknown; text?: unknown; actions?: unknown } | undefined
      if (!isText(m.altText, LINE_LIMITS.altTextLength) || !t || t.type !== 'buttons' || !isText(t.text, LINE_LIMITS.buttonsTextLength)) {
        throw new LineMessageError('LINE_TEMPLATE_INVALID')
      }
      if (!Array.isArray(t.actions) || t.actions.length < 1 || t.actions.length > LINE_LIMITS.buttonsActions) {
        throw new LineMessageError('LINE_TEMPLATE_ACTIONS')
      }
      for (const a of t.actions as Array<Record<string, unknown>>) {
        if (!isText(a?.label, LINE_LIMITS.actionLabelLength)) throw new LineMessageError('LINE_ACTION_LABEL')
        if (a.type === 'postback' && isText(a.data, LINE_LIMITS.postbackDataLength)) continue
        if (a.type === 'uri' && typeof a.uri === 'string' && /^https:\/\//.test(a.uri)) continue
        throw new LineMessageError('LINE_ACTION_INVALID')
      }
      continue
    }
    if (m.type === 'flex') {
      const c = m.contents as { type?: unknown } | undefined
      if (!isText(m.altText, LINE_LIMITS.altTextLength) || !c || (c.type !== 'bubble' && c.type !== 'carousel')) {
        throw new LineMessageError('LINE_FLEX_INVALID')
      }
      if (new TextEncoder().encode(JSON.stringify(c)).length > LINE_LIMITS.flexBytes) throw new LineMessageError('LINE_FLEX_TOO_LARGE')
      for (const a of flexActions(c)) {
        if (a.type === 'postback' && isText(a.data, LINE_LIMITS.postbackDataLength)) continue
        if (a.type === 'uri' && typeof a.uri === 'string' && /^(https:\/\/|tel:)/.test(a.uri)) continue
        throw new LineMessageError('LINE_ACTION_INVALID')
      }
      continue
    }
    throw new LineMessageError('LINE_MESSAGE_TYPE')
  }
}

/** Quick reply: 1–13 buttons, each a postback or the chat's camera / photo picker, with a label LINE accepts. */
function assertQuickReply(q: unknown): void {
  const items = (q as { items?: unknown } | null)?.items
  if (!Array.isArray(items) || items.length < 1 || items.length > LINE_LIMITS.quickReplyItems) throw new LineMessageError('LINE_QUICK_REPLY')
  for (const it of items as Array<Record<string, unknown>>) {
    const a = it?.action as Record<string, unknown> | undefined
    if (it?.type !== 'action' || !a || !isText(a.label, LINE_LIMITS.actionLabelLength)) throw new LineMessageError('LINE_QUICK_REPLY')
    if (a.type === 'camera' || a.type === 'cameraRoll') continue
    if (a.type === 'postback' && isText(a.data, LINE_LIMITS.postbackDataLength)) continue
    throw new LineMessageError('LINE_QUICK_REPLY')
  }
}

/** Every `action` object anywhere inside a flex container (same walk as the database check). */
function flexActions(node: unknown, out: Array<Record<string, unknown>> = []): Array<Record<string, unknown>> {
  if (Array.isArray(node)) node.forEach((n) => flexActions(n, out))
  else if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (k === 'action' && v && typeof v === 'object' && !Array.isArray(v)) out.push(v as Record<string, unknown>)
      flexActions(v, out)
    }
  }
  return out
}
