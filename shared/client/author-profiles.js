import { normalizeProfileLinks } from './profile-links.js'
import { normalizePrivateAdvertisement } from './private-advertisement.js'

// Profile covers are content-addressed, verified images, not remote tracking URLs.
export const isProfileBackground = value => typeof value === 'string' && /^\/#[-_A-Za-z0-9]{43}$/.test(value)

export function mergeAuthorProfile(profiles, { author, id, timestamp, parsed }) {
  if (!parsed || parsed.edit || parsed.reply || parsed.replyHash || parsed.replyto || parsed.replyTo
      || String(parsed.type || '').startsWith('git-')) return
  let profile = profiles.get(author)
  for (const field of ['name', 'image', 'bio', 'links', 'private', 'background']) {
    const value = parsed[field]
    if (field === 'links' ? !Array.isArray(value) : field === 'private' ? !normalizePrivateAdvertisement(value) : typeof value !== 'string') continue
    if (field === 'background' && value !== '' && !isProfileBackground(value)) continue
    if (field === 'name' && !value.trim()) continue
    const current = profile?.[field]
    if (current && (current.timestamp > timestamp || (current.timestamp === timestamp && current.id <= id))) continue
    profile = {
      ...profile,
      [field]: { id, timestamp, value: field === 'links' ? normalizeProfileLinks(value) : field === 'private' ? normalizePrivateAdvertisement(value) : value.trim() },
    }
  }
  if (profile?.image?.id === id) {
    profile = { ...profile, photoState: parsed.image_original && parsed.image_crop
      ? { original: parsed.image_original, crop: parsed.image_crop } : null }
  }
  if (profile?.background?.id === id) {
    profile = { ...profile, backgroundState: profile.background.value && isProfileBackground(parsed.background_original) && parsed.background_crop
      ? { original: parsed.background_original, crop: parsed.background_crop } : null }
  }
  if (profile) profiles.set(author, profile)
}
