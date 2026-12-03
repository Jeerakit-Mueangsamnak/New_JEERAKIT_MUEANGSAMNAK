/**
 * In-app notifications (Master v4.3.1 §27). Created on the server (rental_overdue_scan:
 * delivery due, return due soon, overdue, payment due, low stock — raised per member for the menus they hold, switched
 * on/off and timed for the whole shop in ตั้งค่าระบบ › การแจ้งเตือนของร้าน). The app reads public.notifications (RLS: own or menu-addressed rows)
 * and marks them read / handled through notification_mark. Notices never change business data.
 */
import { createClient } from '@/lib/supabase/client'
import { rpc, selectRows } from '@/lib/db/rpc'

export type NotificationType =
  | 'RENTAL_DUE_SOON'
  | 'RENTAL_OVERDUE'
  | 'DELIVERY_DUE'
  | 'PAYMENT_DUE'
  | 'LOW_STOCK'
  | 'APPOINTMENT_DUE'
  | 'JOB_STEP'
  | 'JOB_ACCEPT_LATE'
  | 'LINE_LINKED'
  | 'LINE_FRIEND_NEW'
  | 'LINE_REGISTER_PENDING'
  | 'LINE_IMAGE'
  | 'LINE_APPOINT'
  | 'OTHER'
export type NotificationStatus = 'UNREAD' | 'READ' | 'HANDLED' | 'DISMISSED'

export interface ActionableNotificationData {
  sourceType?: string
  sourceId?: string
  severity?: string
  [key: string]: unknown
}

export interface ActionableNotification {
  id: string
  type: NotificationType
  title: string
  message: string
  data: ActionableNotificationData
  status: NotificationStatus
  createdAt: string
  actionedAt?: string
}

const KNOWN: ReadonlySet<string> = new Set([
  'RENTAL_DUE_SOON', 'RENTAL_OVERDUE', 'DELIVERY_DUE', 'PAYMENT_DUE', 'LOW_STOCK', 'APPOINTMENT_DUE',
  'JOB_STEP', 'JOB_ACCEPT_LATE', 'LINE_LINKED', 'LINE_FRIEND_NEW', 'LINE_REGISTER_PENDING', 'LINE_IMAGE', 'LINE_APPOINT',
])

let _cachedNotifications: ActionableNotification[] | null = null

export function setCachedNotifications(notifications: ActionableNotification[]): void {
  _cachedNotifications = notifications
}

export function loadNotifications(): ActionableNotification[] {
  return _cachedNotifications || []
}

function notifyChanged(): void {
  if (typeof window === 'undefined') return
  try {
    window.dispatchEvent(new Event('app-storage-update'))
  } catch {
    // best-effort
  }
}

export async function fetchNotificationsFromSupabase(): Promise<ActionableNotification[]> {
  const supabase = createClient()
  // Notices follow the shop's settings (ตั้งค่าระบบ › การแจ้งเตือนของร้าน). The OWNER may read every row,
  // so the bell asks only for this member's own rows and the menu-addressed ones.
  const { data: sessionData } = await supabase.auth.getSession()
  const me = sessionData.session?.user.id
  const rows = await selectRows<{
    id: string
    event_type: string
    severity: string
    title: string
    body: string | null
    entity_type: string | null
    entity_id: string | null
    status: string
    created_at: string
    handled_at: string | null
  }>(
    supabase
      .from('notifications')
      .select('id, event_type, severity, title, body, entity_type, entity_id, status, created_at, handled_at')
      .in('status', ['UNREAD', 'READ', 'HANDLED'])
      .or(me ? `recipient_user_id.eq.${me},recipient_menu.not.is.null` : 'recipient_menu.not.is.null')
      .order('created_at', { ascending: false })
      .limit(200)
  )
  _cachedNotifications = rows.map((n) => ({
    id: n.id,
    type: (KNOWN.has(n.event_type) ? n.event_type : 'OTHER') as NotificationType,
    title: n.title,
    message: n.body || '',
    data: { sourceType: n.entity_type || undefined, sourceId: n.entity_id || undefined, severity: n.severity },
    status: n.status as NotificationStatus,
    createdAt: n.created_at,
    actionedAt: n.handled_at || undefined,
  }))
  notifyChanged()
  return _cachedNotifications
}

/** Marks one notice on the server and in the cache. */
export async function markNotificationStatus(id: string, status: 'READ' | 'HANDLED' | 'DISMISSED'): Promise<ActionableNotification[]> {
  await rpc('notification_mark', { p_notification_id: id, p_status: status })
  _cachedNotifications = loadNotifications().map((n) => (n.id === id ? { ...n, status } : n))
  notifyChanged()
  return _cachedNotifications
}

/** Marks every unread notice I can see as read in one call (notification_mark_all_read); on failure nothing changes. */
export async function markAllNotificationsRead(): Promise<ActionableNotification[]> {
  await rpc('notification_mark_all_read', {})
  _cachedNotifications = loadNotifications().map((n) => (n.status === 'UNREAD' ? { ...n, status: 'READ' } : n))
  notifyChanged()
  return _cachedNotifications
}

/**
 * Live notices: every device of the shop (owner, staff) reloads the list as soon as the server
 * adds or changes a notice (Supabase Realtime on public.notifications; RLS decides which rows a
 * member hears about). Returns the unsubscribe function.
 */
export function subscribeNotifications(): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null
  const reload = () => {
    if (timer) clearTimeout(timer)
    // a scan inserts many rows at once: reload once after they settle
    timer = setTimeout(() => void fetchNotificationsFromSupabase().catch(() => undefined), 500)
  }
  const supabase = createClient()
  const channel = supabase
    .channel('notifications-live')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'notifications' }, reload)
    .subscribe()
  return () => {
    if (timer) clearTimeout(timer)
    void supabase.removeChannel(channel)
  }
}

/** Runs the server notice scan (OWNER / scheduled job only); others simply skip it. */
export async function runNotificationScan(): Promise<void> {
  try {
    await rpc('rental_overdue_scan')
  } catch {
    // not the OWNER: the scheduled job / OWNER session creates the notices
  }
}

/** Bell tabs: the four kinds of notice the shop follows (system, due work, bills, stock). */
export type NotificationGroup = 'SYSTEM' | 'WORK' | 'BILL' | 'STOCK'

export const NOTIFICATION_GROUPS: { key: NotificationGroup; label: string }[] = [
  { key: 'SYSTEM', label: 'ระบบ' },
  { key: 'WORK', label: 'งานถึงกำหนด' },
  { key: 'BILL', label: 'บิล' },
  { key: 'STOCK', label: 'สต็อก' },
]

export function notificationGroup(n: Pick<ActionableNotification, 'type'>): NotificationGroup {
  switch (n.type) {
    case 'APPOINTMENT_DUE':
    case 'DELIVERY_DUE':
    case 'JOB_STEP':
    case 'JOB_ACCEPT_LATE':
      return 'WORK'
    case 'PAYMENT_DUE':
    case 'RENTAL_DUE_SOON':
    case 'RENTAL_OVERDUE':
      return 'BILL'
    case 'LOW_STOCK':
      return 'STOCK'
    default:
      return 'SYSTEM'
  }
}
