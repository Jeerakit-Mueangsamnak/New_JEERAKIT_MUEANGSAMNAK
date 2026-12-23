import { passwordError } from '@/features/auth/services/account-rules'

export const validatePassword = (pwd: string, _context?: any) => {
  const error = passwordError(pwd)
  return error ? { isValid: false, error } : { isValid: true, error: null }
}
