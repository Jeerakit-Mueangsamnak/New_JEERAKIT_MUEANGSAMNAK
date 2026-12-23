'use server'

import { createClient as createServerSupabase } from '@/lib/supabase/server'
import { createAdminClient, validateSupabaseAdminConfig } from '@/lib/supabase/admin'
import { getSupabasePublicKey, getSupabaseUrl } from '@/lib/supabase/env'
import { createClient as createSupabaseJsClient } from '@supabase/supabase-js'
import { SYSTEM_SETUP_ERROR, WRONG_CREDENTIALS, normalizeUsername, resolveUsernameToEmail } from '@/lib/supabase/username-auth'
import { cleanUsernameInput, passwordError, usernameError } from '@/features/auth/services/account-rules'
import { cleanEmailInput, emailFormatError } from '@/features/auth/services/email-format'
import { loginThrottleKeys, loginWaitMessage, loginWaitSeconds, recordLoginAttempt } from '@/lib/supabase/login-throttle'

/** Supabase Auth refused the password by its own policy (Dashboard: Auth > Password requirements). */
// Should not happen while Supabase's requirement matches account-rules.ts
const SUPABASE_WEAK_PASSWORD = 'ระบบยืนยันตัวตนไม่รับรหัสผ่านนี้ กรุณาติดต่อเจ้าของร้าน'
/** Supabase's e-mail sending limit was hit. Same text whether or not the address has an account. */
const EMAIL_RATE_LIMITED = 'ส่งอีเมลบ่อยเกินไป กรุณารอประมาณ 1 ชั่วโมงแล้วลองใหม่'

/**
 * Client used only to ask Supabase to send an e-mail link (sign-up confirmation, resend,
 * password reset). Implicit flow: the link returns with the result in the URL fragment, so it
 * works in any browser / device / the Gmail app. The cookie (PKCE) client ties the link to the
 * browser that asked for it, which broke links opened from the Gmail app (2026-12-24).
 * No session is kept here; links stay single use with Supabase's expiry.
 */
function createEmailLinkClient() {
  return createSupabaseJsClient(getSupabaseUrl(), getSupabasePublicKey(), {
    auth: { flowType: 'implicit', persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  })
}

/** An unknown user name answers after about the same time as a wrong password, so timing does not tell them apart. */
const unknownUserDelay = () => new Promise((resolve) => setTimeout(resolve, 250 + Math.floor(Math.random() * 250)))

export interface AuthActionResult<T = unknown> {
  success: boolean
  error?: string
  data?: T
}

/**
 * Login with username and password:
 * 1. Checks Supabase configuration (returns config error if invalid)
 * 2. Resolves username to email strictly on the server using admin client
 * 3. Authenticates using Supabase Auth signInWithPassword via SSR client
 * 4. Sets session cookies automatically
 * 5. Returns unified error "ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง" on any credential failure
 * A wrong password is refused; many wrong tries make that user name + device address wait a while (owner
 * 2026-11-12, lib/supabase/login-throttle.ts) — never a permanent lock. A forgotten password is reset with the
 * Supabase e-mail link.
 */
export async function loginWithUsername(formData: {
  username: string
  password: string
}): Promise<AuthActionResult> {
  try {
    const rawUsername = formData.username || ''
    const rawPassword = formData.password || ''

    if (!rawUsername.trim() || !rawPassword) {
      return {
        success: false,
        error: WRONG_CREDENTIALS,
      }
    }

    // Check Supabase public key configuration for SSR client
    const publishableKey = getSupabasePublicKey()
    if (!publishableKey || publishableKey.includes('placeholder')) {
      console.error('Supabase publishable key missing or placeholder (NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY / NEXT_PUBLIC_SUPABASE_ANON_KEY)')
      return { success: false, error: SYSTEM_SETUP_ERROR }
    }

    // 1. Resolve username to email strictly on the server
    const throttle = await loginThrottleKeys(rawUsername)
    const wait = await loginWaitSeconds(throttle)
    if (wait > 0) {
      return { success: false, error: loginWaitMessage(wait) }
    }

    const resolveResult = await resolveUsernameToEmail(rawUsername)
    if (!resolveResult.success || !resolveResult.email) {
      if (!resolveResult.error || resolveResult.error === WRONG_CREDENTIALS) {
        await recordLoginAttempt(throttle, false)
        await unknownUserDelay()
      }
      return {
        success: false,
        error: resolveResult.error || WRONG_CREDENTIALS,
      }
    }

    // 2. Validate password and establish session via SSR client
    let serverClient
    try {
      serverClient = await createServerSupabase()
    } catch (serverClientErr: unknown) {
      console.error('Failed to create server Supabase client:', serverClientErr)
      return { success: false, error: SYSTEM_SETUP_ERROR }
    }

    const { data: signInData, error: signInError } = await serverClient.auth.signInWithPassword({
      email: resolveResult.email,
      password: rawPassword,
    })

    if (signInError) {
      // Correct password but email not yet confirmed (Supabase "Confirm email" is enabled)
      if (signInError.code === 'email_not_confirmed') {
        return {
          success: false,
          error: 'บัญชีนี้ยังไม่ได้ยืนยันอีเมล กรุณากดลิงก์ยืนยันในอีเมลก่อนเข้าสู่ระบบ',
        }
      }

      // Network / Supabase outage — not a credential problem
      if (signInError.name === 'AuthRetryableFetchError' || !signInError.status || signInError.status >= 500) {
        console.error('Supabase Auth unavailable during login:', signInError.message)
        return {
          success: false,
          error: 'เชื่อมต่อระบบเข้าสู่ระบบไม่ได้ในขณะนี้ กรุณาลองใหม่อีกครั้ง',
        }
      }

      const errMsg = (signInError.message || '').toLowerCase()
      // Differentiate config / API key / infrastructure errors from credential errors
      if (
        signInError.status === 401 ||
        errMsg.includes('api key') ||
        errMsg.includes('jwt') ||
        errMsg.includes('unauthorized') ||
        errMsg.includes('url')
      ) {
        console.error('Supabase Auth config error during login:', signInError.message)
        return { success: false, error: SYSTEM_SETUP_ERROR }
      }

      // Credential failure (e.g. invalid password)
      await recordLoginAttempt(throttle, false)
      return {
        success: false,
        error: WRONG_CREDENTIALS,
      }
    }

    if (!signInData?.session) {
      return {
        success: false,
        error: WRONG_CREDENTIALS,
      }
    }

    // Correct password: the user name + address pair starts counting again
    await recordLoginAttempt(throttle, true)

    // Correct password, but only an OWNER-approved ACTIVE member may hold a session
    if (resolveResult.memberStatus !== 'ACTIVE') {
      try {
        await serverClient.auth.signOut()
      } catch {
        // The session cookie is still cleared by the next middleware pass
      }
      return {
        success: false,
        error:
          resolveResult.memberStatus === 'SUSPENDED'
            ? 'บัญชีนี้ถูกระงับการใช้งาน กรุณาติดต่อเจ้าของร้าน'
            : 'บัญชีนี้ยังรอเจ้าของร้านอนุมัติ เมื่ออนุมัติแล้วจึงจะเข้าสู่ระบบได้',
      }
    }

    return {
      success: true,
      data: {
        userId: signInData.user.id,
      },
    }
  } catch (err: unknown) {
    console.error('Unexpected error in loginWithUsername:', err)
    const msg = err instanceof Error ? err.message : ''
    if (msg.includes('Supabase') || msg.includes('KEY') || msg.includes('URL')) {
      return { success: false, error: SYSTEM_SETUP_ERROR }
    }
    return {
      success: false,
      error: WRONG_CREDENTIALS,
    }
  }
}

/**
 * Site origin used to build Supabase email links (must be in Supabase Auth "Redirect URLs").
 * Priority: NEXT_PUBLIC_SITE_URL -> request Origin -> VERCEL_URL -> localhost.
 */
async function getSiteUrl(): Promise<string> {
  const configured = (process.env.NEXT_PUBLIC_SITE_URL || '').trim().replace(/\/+$/, '')
  if (configured) return configured

  try {
    const { headers } = await import('next/headers')
    const origin = (await headers()).get('origin')
    if (origin) return origin.replace(/\/+$/, '')
  } catch {
    // Outside a request context (tests / scripts)
  }

  return process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : 'http://localhost:3000'
}

/**
 * Register user:
 * 1. Normalizes fields
 * 2. Checks username uniqueness (case-insensitive, server-side via admin client)
 * 3. Signs up with Supabase Auth (username / first / last name in user metadata)
 * 4. The DB trigger on auth.users creates the linked public.profiles row
 * 5. Supabase sends the confirmation email; its link returns through /auth/callback
 */
export async function registerUser(formData: {
  firstName: string
  lastName: string
  email: string
  username: string
  password: string
}): Promise<AuthActionResult> {
  try {
    const firstName = (formData.firstName || '').trim()
    const lastName = (formData.lastName || '').trim()
    const rawEmail = (formData.email || '').trim()
    const rawUsername = (formData.username || '').trim()
    const password = formData.password || ''

    if (!rawEmail || !rawUsername || !password) {
      return {
        success: false,
        error: 'กรุณากรอกข้อมูลที่จำเป็นให้ครบถ้วน',
      }
    }

    // Stored with its letter case (owner 2026-12-24: starts with a capital); unique and signed in case-insensitively
    const cleanUsername = cleanUsernameInput(rawUsername)
    const cleanEmail = rawEmail.toLowerCase()

    // Validation (account-rules.ts, same rules as the sign-up screen)
    const nameError = usernameError(cleanUsername)
    if (nameError) {
      return { success: false, error: nameError }
    }

    const pwdError = passwordError(password)
    if (pwdError) {
      return { success: false, error: pwdError }
    }

    const configCheck = validateSupabaseAdminConfig()
    if (!configCheck.isValid) {
      console.error('Supabase admin config invalid:', configCheck.error)
      return { success: false, error: SYSTEM_SETUP_ERROR }
    }

    // Check if username already exists in profiles (never proceed if the lookup itself failed,
    // otherwise an Auth user could be created without a usable username mapping)
    const adminClient = createAdminClient()
    const { data: existingProfile, error: profileLookupError } = await adminClient
      .from('profiles')
      .select('id')
      .eq('username_key', normalizeUsername(cleanUsername))
      .maybeSingle()

    if (profileLookupError) {
      console.error('Register profile lookup error:', profileLookupError)
      if (profileLookupError.code === 'PGRST205' || profileLookupError.code === '42P01') {
        return { success: false, error: SYSTEM_SETUP_ERROR }
      }
      return {
        success: false,
        error: 'เชื่อมต่อฐานข้อมูลไม่ได้ กรุณาลองใหม่อีกครั้ง',
      }
    }

    if (existingProfile) {
      return {
        success: false,
        error: 'ชื่อผู้ใช้งานนี้ถูกใช้งานแล้ว กรุณาเลือกชื่อผู้ใช้อื่น',
      }
    }

    // Call Supabase Auth signUp
    const siteUrl = await getSiteUrl()
    const { data: signUpData, error: signUpError } = await createEmailLinkClient().auth.signUp({
      email: cleanEmail,
      password: password,
      options: {
        emailRedirectTo: `${siteUrl}/auth/callback?next=/verify-email`,
        data: {
          username: cleanUsername,
          first_name: firstName,
          last_name: lastName,
        },
      },
    })

    if (signUpError || !signUpData.user) {
      console.error('Supabase signUp error:', signUpError?.code || signUpError?.message)
      // The profile trigger rejects duplicate usernames (unique index) -> Auth reports a DB error
      if (signUpError?.code === 'unexpected_failure' || /database error/i.test(signUpError?.message || '')) {
        return {
          success: false,
          error: 'ชื่อผู้ใช้งานนี้ถูกใช้งานแล้ว หรือระบบสร้างโปรไฟล์ไม่สำเร็จ กรุณาลองใหม่อีกครั้ง',
        }
      }
      if (signUpError?.code === 'user_already_exists' || signUpError?.code === 'email_exists') {
        // Not "this e-mail is registered": that would tell anyone which addresses have an account (audit 2026-11-12)
        return {
          success: false,
          error: 'ลงทะเบียนด้วยอีเมลนี้ไม่ได้ หากเคยสมัครแล้วให้เข้าสู่ระบบหรือกดลืมรหัสผ่าน',
        }
      }
      if (signUpError?.code === 'weak_password') {
        return { success: false, error: SUPABASE_WEAK_PASSWORD }
      }
      if (signUpError?.code === 'over_email_send_rate_limit' || signUpError?.status === 429) {
        return { success: false, error: EMAIL_RATE_LIMITED }
      }
      return {
        success: false,
        error: 'ไม่สามารถลงทะเบียนได้ กรุณาลองใหม่อีกครั้ง',
      }
    }

    // With "Confirm email" enabled Supabase hides existing emails by returning a user with no identities
    if (Array.isArray(signUpData.user.identities) && signUpData.user.identities.length === 0) {
      return {
        success: false,
        error: 'อีเมลนี้ถูกใช้ลงทะเบียนแล้ว',
      }
    }

    return {
      success: true,
    }
  } catch (err: unknown) {
    console.error('Unexpected error in registerUser:', err)
    return {
      success: false,
      error: 'เกิดข้อผิดพลาดในการลงทะเบียน กรุณาลองใหม่อีกครั้ง',
    }
  }
}

/**
 * Forgot password:
 * Sends a password reset email using Supabase Auth.
 * The email link returns through /auth/callback, which creates the recovery session
 * and then forwards to /reset-password.
 */
export async function resetPasswordForEmail(email: string): Promise<AuthActionResult> {
  try {
    const formatError = emailFormatError(email)
    if (formatError) {
      return { success: false, error: formatError }
    }

    const siteUrl = await getSiteUrl()

    const { error } = await createEmailLinkClient().auth.resetPasswordForEmail(cleanEmailInput(email), {
      redirectTo: `${siteUrl}/auth/callback?next=/reset-password`,
    })

    if (error) {
      // Don't expose if account exists or not, standard practice for security
      // Just log it and return generic success or specific non-enumeration errors if any
      console.error('Reset password error:', error.code || error.message)
      // Supabase's mail limit (built-in sender: a few mails per hour) -> say "wait", not "failed"
      if (error.code === 'over_email_send_rate_limit' || error.status === 429) {
        return { success: false, error: EMAIL_RATE_LIMITED }
      }
      return { success: false, error: 'ไม่สามารถส่งลิงก์รีเซ็ตรหัสผ่านได้ กรุณาลองใหม่อีกครั้ง' }
    }

    return { success: true }
  } catch (err: unknown) {
    console.error('Reset password exception:', err)
    return { success: false, error: 'เกิดข้อผิดพลาดไม่ทราบสาเหตุ' }
  }
}

/**
 * Resend the sign-up confirmation e-mail (verify-email page). Same answer whether or not the
 * address has an account, so it does not tell anyone which addresses are registered.
 */
export async function resendSignupEmail(email: string): Promise<AuthActionResult> {
  try {
    const formatError = emailFormatError(email)
    if (formatError) {
      return { success: false, error: formatError }
    }
    const siteUrl = await getSiteUrl()
    const { error } = await createEmailLinkClient().auth.resend({
      type: 'signup',
      email: cleanEmailInput(email),
      options: { emailRedirectTo: `${siteUrl}/auth/callback?next=/verify-email` },
    })
    if (error) {
      console.error('Resend signup email error:', error.code || error.message)
      if (error.code === 'over_email_send_rate_limit' || error.status === 429) {
        return { success: false, error: EMAIL_RATE_LIMITED }
      }
      if (error.code === 'validation_failed' || error.code === 'email_address_invalid') {
        return { success: false, error: 'รูปแบบอีเมลไม่ถูกต้อง เช่น name@gmail.com' }
      }
      return { success: false, error: 'ไม่สามารถส่งอีเมลยืนยันได้ กรุณาลองใหม่อีกครั้ง' }
    }
    return { success: true }
  } catch (err: unknown) {
    console.error('Resend signup email exception:', err)
    return { success: false, error: 'เกิดข้อผิดพลาดในการเชื่อมต่อระบบ' }
  }
}

/**
 * Update password (for reset password flow / change password):
 * Uses the active session to update the user's password.
 */
export async function updatePassword(password: string): Promise<AuthActionResult> {
  try {
    const pwdError = passwordError(password)
    if (pwdError) {
      return { success: false, error: pwdError }
    }

    const serverClient = await createServerSupabase()

    // Must have a real Supabase session (recovery session from /auth/callback, or a logged-in user)
    const { data: userData } = await serverClient.auth.getUser()
    if (!userData?.user) {
      return {
        success: false,
        error: 'ลิงก์รีเซ็ตรหัสผ่านไม่ถูกต้องหรือหมดอายุ กรุณาขอลิงก์ใหม่อีกครั้ง',
      }
    }

    const { error } = await serverClient.auth.updateUser({
      password: password,
    })

    if (error) {
      console.error('Update password error:', error.code || error.message)
      if (error.code === 'same_password') {
        return { success: false, error: 'รหัสผ่านใหม่ต้องไม่ซ้ำกับรหัสผ่านเดิม' }
      }
      if (error.code === 'weak_password') {
        return { success: false, error: SUPABASE_WEAK_PASSWORD }
      }
      return { success: false, error: 'ไม่สามารถเปลี่ยนรหัสผ่านได้ กรุณาลองใหม่อีกครั้ง' }
    }

    return { success: true }
  } catch (err: unknown) {
    console.error('Update password exception:', err)
    return { success: false, error: 'เกิดข้อผิดพลาดไม่ทราบสาเหตุ' }
  }
}

/**
 * Signed-in user changes their own password: the current password is checked first
 * (with a throw-away client that keeps no session), then the new one is saved.
 */
export async function changeOwnPassword(currentPassword: string, newPassword: string): Promise<AuthActionResult> {
  try {
    if (!currentPassword) return { success: false, error: 'กรุณากรอกรหัสผ่านเดิม' }
    const serverClient = await createServerSupabase()
    const { data: userData } = await serverClient.auth.getUser()
    const email = userData?.user?.email
    if (!email) return { success: false, error: 'กรุณาเข้าสู่ระบบใหม่อีกครั้ง' }

    const { createClient } = await import('@supabase/supabase-js')
    const { getSupabaseUrl } = await import('@/lib/supabase/env')
    const probe = createClient(getSupabaseUrl(), getSupabasePublicKey(), {
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const { error: verifyError } = await probe.auth.signInWithPassword({ email, password: currentPassword })
    if (verifyError) return { success: false, error: 'รหัสผ่านเดิมไม่ถูกต้อง' }
    await probe.auth.signOut({ scope: 'local' })

    return updatePassword(newPassword)
  } catch (err: unknown) {
    console.error('Change password exception:', err)
    return { success: false, error: 'เกิดข้อผิดพลาดไม่ทราบสาเหตุ' }
  }
}

/**
 * Re-export getCurrentUser for Server Actions and server modules
 */
export async function getCurrentUser() {
  const { getCurrentUser: getAuthUser } = await import('@/features/auth/services/auth')
  return getAuthUser()
}

/**
 * Server action to sign out and clear SSR session cookies
 */
export async function logout(): Promise<AuthActionResult> {
  try {
    const serverClient = await createServerSupabase()
    await serverClient.auth.signOut({ scope: 'local' })
    return {
      success: true,
    }
  } catch {
    return {
      success: false,
      error: 'เกิดข้อผิดพลาดในการออกจากระบบ',
    }
  }
}
