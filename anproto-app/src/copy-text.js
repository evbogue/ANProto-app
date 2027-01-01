import { toast } from 'sonner'

export async function copyText(value, message) {
  try {
    await navigator.clipboard.writeText(value)
    toast.success(message)
    return true
  } catch {
    return false
  }
}
