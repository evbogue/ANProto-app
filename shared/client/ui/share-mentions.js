import { bindMentionPopover } from './mention-popover.js'

bindMentionPopover((link, host) => {
  host.replaceChildren()
  if (!link) return
  const { mentionKey: key, mentionName: name, mentionBio: bio, mentionAvatar: avatar, mentionFallback: fallback, mentionFollow: follow } = link.dataset
  const short = key.slice(0, 8) + '…' + key.slice(-5)
  const displayName = name || short
  function element(tag, className, text) {
    const node = document.createElement(tag)
    node.className = className
    if (text) node.textContent = text
    return node
  }
  const header = element('div', 'mention-profile-header')
  const photo = element('a', 'mention-profile-avatar')
  const initials = element('span', '', Array.from(displayName).slice(0, 2).join('').toUpperCase())
  photo.append(initials)
  photo.href = link.href
  photo.setAttribute('aria-label', 'Profile for ' + displayName)
  // Assign src only when opened; signed-out pages never load remote avatars.
  if (avatar) {
    const image = document.createElement('img')
    image.alt = ''; image.decoding = 'async'; image.referrerPolicy = 'no-referrer'
    image.hidden = true
    image.addEventListener('load', () => { initials.hidden = true; image.hidden = false })
    image.addEventListener('error', () => {
      if (fallback && image.getAttribute('src') !== fallback) image.src = fallback
      else { image.remove(); initials.hidden = false }
    })
    image.src = avatar
    photo.append(image)
  }
  const identity = element('div', 'mention-profile-identity')
  const title = element('a', 'mention-profile-name', displayName); title.href = link.href
  const code = element('code', 'mention-profile-key', short); code.title = key
  identity.append(title, code)
  header.append(photo, identity); host.append(header)
  if (bio) host.append(element('p', 'mention-profile-bio', bio))
  if (follow) {
    const footer = element('div', 'mention-profile-footer')
    const button = element('a', 'mention-profile-follow', 'Follow')
    button.href = follow
    button.setAttribute('aria-label', 'Follow ' + displayName)
    footer.append(button); host.append(footer)
  }
})
