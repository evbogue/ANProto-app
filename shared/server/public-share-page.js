import { isProfileBackground } from '../client/author-profiles.js'
import { mentionKey } from '../client/mentions.js'
import { publicationCredits } from '../client/publication-credits.js'
import { gitCardLinks, gitCardType, gitPushGroups, gitRepositoryDisplayName, gitFeedRows } from '../client/git-feed.js'
import { activityPanel, activityLabels } from '../client/ui/activity-panel.js'
import { andfsImageMetadata, attachmentDisplayBody, isAndFSPlayableMedia, isInlinePlayableBlock } from '../client/andfs.js'
import { isMessageHash } from '../client/protocol.js'
import { anprotoMark } from '../client/ui/anproto-mark.js'
import { formatBytes, human, reactionPreview } from '../client/ui/format.js'
import { parseMessageBody } from '../client/ui/body.js'
import { safeLinkURL } from '../client/ui/image-source.js'

const icon = paths => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"
  stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths.map(d => `<path d="${d}"/>`).join('')}</svg>`
const mark = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"
  stroke="currentColor" stroke-width="${anprotoMark.strokeWidth}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${anprotoMark.path}"/><circle cx="${anprotoMark.eye.cx}" cy="${anprotoMark.eye.cy}" r="${anprotoMark.eye.r}" fill="currentColor" stroke="none"/></svg>`
// Lucide ArrowRight, MessageSquare, Link2, Ellipsis, SunMoon.
const appIcon = icon(['M5 12h14', 'm12 5 7 7-7 7'])
const reactIcon = icon(['M22 11v1a10 10 0 1 1-9-10','M16 8h6','M19 5v6','M8 14s1.5 2 4 2 4-2 4-2','M9 9h.01','M15 9h.01'])
const repeatIcon = icon(['m17 2 4 4-4 4','M3 11V9a3 3 0 0 1 3-3h15','m7 22-4-4 4-4','M21 13v2a3 3 0 0 1-3 3H3'])
const replyIcon = icon(['M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'])
const shareIcon = icon(['M9 17H7A5 5 0 0 1 7 7h2', 'M15 7h2a5 5 0 1 1 0 10h-2', 'M8 12h8'])
const themeIcon = icon(['M12 8a2.83 2.83 0 0 0 4 4 4 4 0 1 1-4-4', 'M12 2v2', 'M12 20v2', 'm4.9 4.9 1.4 1.4', 'm17.7 17.7 1.4 1.4', 'M2 12h2', 'M20 12h2', 'm6.3 17.7-1.4 1.4', 'm19.1 4.9-1.4 1.4'])
// Lucide Info, Search, LogIn — same symbols as the shadcn app header.
const infoIcon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>`
const searchIcon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21 21-4.34-4.34"/><circle cx="11" cy="11" r="8"/></svg>`
const signInIcon = icon(['m10 17 5-5-5-5', 'M15 12H3', 'M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4'])
// Lucide CircleHelp, matching the in-app HelpPopover.
// Lucide QrCode, matching the in-app profile Share QR button.
const qrIcon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="5" height="5" x="3" y="3" rx="1"/><rect width="5" height="5" x="16" y="3" rx="1"/><rect width="5" height="5" x="3" y="16" rx="1"/><path d="M21 16h-3a2 2 0 0 0-2 2v3"/><path d="M21 21v.01"/><path d="M12 7v3a2 2 0 0 1-2 2H7"/><path d="M3 12h.01"/><path d="M12 3h.01"/><path d="M12 16v.01"/><path d="M16 12h1"/><path d="M21 12v.01"/><path d="M12 21v-1"/></svg>`
const ellipsisIcon = icon(['M5 12h.01','M12 12h.01','M19 12h.01'])
const arrowUpRightIcon = icon(['M7 7h10v10','M7 17 17 7'])
const gitBranchIcon = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3v12m12-6a9 9 0 0 1-9 9"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="6" r="3"/></svg>'
const gitCommitIcon = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12h6m6 0h6"/><circle cx="12" cy="12" r="3"/></svg>'
const gitDiffIcon = icon(['m8 6-6 6 6 6','m16 6 6 6-6 6','m14 4-4 16'])
const chevronRightIcon = icon(['m9 18 6-6-6-6'])
const copyIcon = icon(['M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z','M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1'])
const helpIcon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/></svg>`

const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char])
const altText = value => String(value ?? '').replace(/&(?:amp|quot|lt|gt|#(?:39|38|91|92|93));/g, entity => ({
  '&amp;': '&', '&quot;': '"', '&lt;': '<', '&gt;': '>', '&#39;': "'", '&#38;': '&',
  '&#91;': '[', '&#92;': '\\', '&#93;': ']',
})[entity])
const nameOf = (post, authorProfiles = {}) => authorProfiles[post.author]?.name
  || (post.parsed?.type !== 'git-repo' && typeof post.parsed?.name === 'string' && post.parsed.name.trim())
  || post.author.slice(0, 12)
const clip = (value, max) => Array.from(String(value || '').trim().replace(/\s+/g, ' ')).slice(0, max).join('')
const siteNameOf = canonicalOrigin => {
  try {
    const host = new URL(canonicalOrigin).hostname
    if (host.endsWith('anproto.com')) return 'Anproto'
    if ((host === 'wiredove.net' || host.endsWith('.wiredove.net'))) return 'ANProto App'
    return host
  } catch { return 'ANProto' }
}
const headIcons = `<link rel="manifest" href="/manifest.webmanifest?v=2">
<link rel="icon" type="image/svg+xml" sizes="any" href="/anproto-icon.svg?v=2">
<link rel="icon" type="image/png" sizes="16x16" href="/anproto-icon-16.png?v=2">
<link rel="apple-touch-icon" sizes="180x180" href="/anproto-apple-touch.png?v=2">
<meta name="theme-color" content="#111111">`

function textFrom(blocks, includeImageAlt = false) {
  return blocks.flatMap(block => [
    (block.units || []).map(unit => unit.br ? ' ' : unit.literal ? unit.text || '' : altText(unit.text)).join(''),
    ...(includeImageAlt ? (block.images || []).map(image => altText(image.alt)) : []),
    block.code || '',
    ...(block.children ? [textFrom(block.children, includeImageAlt)] : []),
  ]).join(' ')
}

function linkifyHashtags(value, appRoot) {
  let html = ''
  let cursor = 0
  for (const match of value.matchAll(/(^|\s)(#[\p{L}\p{N}_-]+)/gu)) {
    const start = match.index + match[1].length
    html += escape(value.slice(cursor, start))
    html += '<a href="' + escape(appRoot + '#?' + match[2]) + '">' + escape(match[2]) + '</a>'
    cursor = start + match[2].length
  }
  return html + escape(value.slice(cursor))
}

function mentionAttributes(key, ctx) {
  const profile = ctx.authorProfiles?.[key]
  const image = profile?.image
  const hash = typeof image === 'string' && (andfsImageMetadata(image, ctx.canonicalOrigin)?.andfs ||
    (/^[A-Za-z0-9_-]{43}$/.test(image) ? image : /^[A-Za-z0-9+/]{43}=$/.test(image) ? ctx.webID(image) : null))
  const fallback = typeof image === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(image) ? '/blobs/' + encodeURIComponent(image) : ''
  const href = ctx.sitePage || ctx.appRoot === '/app' ? '/app?interact=follow#' + key
    : ctx.appHref(key).replace('#', (ctx.appHref(key).includes('?') ? '&' : '?') + 'interact=follow#')
  const attrs = { key, name: profile?.name, bio: typeof profile?.bio === 'string' ? profile.bio.slice(0, 500) : '',
    avatar: hash ? '/media/' + hash : '', fallback, follow: profile ? href : '' }
  return ' aria-haspopup="dialog" aria-expanded="false"' + Object.entries(attrs).filter(([, value]) => value)
    .map(([name, value]) => ' data-mention-' + name + '="' + escape(value) + '"').join('')
}

function markdownHTML(blocks, ctx) {
  const { webID, imagePaths, appRoot } = ctx
  return blocks.map(block => {
    if (block.youtube) return '<button type="button" class="youtube-embed' + (block.youtube.shorts ? ' youtube-embed-shorts' : '')
      + '" data-youtube-embed="' + escape(block.youtube.embed) + '" aria-label="Play YouTube video (loads from YouTube)">'
      + '<span class="youtube-embed-label">Play YouTube video</span>'
      + '<img class="youtube-embed-thumbnail" src="' + escape(block.youtube.thumbnail) + '" alt="" aria-hidden="true" loading="lazy" decoding="async" referrerpolicy="no-referrer">'
      + '<span class="youtube-embed-play" aria-hidden="true"></span></button>'
    if (block.images) return '<div data-share-gallery>' + block.images.map(image => {
      const path = imagePaths.get(image.src)
      const alt = altText(image.alt)
      if (!path) {
        return '<figure class="image-missing"><span>Image hasn’t arrived</span>'
          + (alt ? '<figcaption>' + escape(alt) + '</figcaption>' : '') + '</figure>'
      }
      const title = altText(image.title || '')
      const link = safeLinkURL(altText(image.link || ''))
      const img = '<img src="' + escape(path) + '" alt="' + escape(alt) + '" loading="lazy" decoding="async"'
        + (title ? ' title="' + escape(title) + '" data-title="' + escape(title) + '"' : '')
        + (link ? ' data-link="' + escape(link) + '"' : '') + '>'
      // In the JS path the local preview cache gets first chance, while
      // visitors with JavaScript off still get the original lazy-loaded image.
      return '<template data-gallery-image>' + img + '</template><noscript>' + img + '</noscript>'
    }).join('') + '</div>'
    if (block.tag === 'hr') return '<hr>'
    if (block.code !== undefined) return '<pre><code>' + escape(block.code) + '</code></pre>'
    const inline = (block.units || []).map(unit => {
      if (unit.br) return '<br>'
      const value = unit.literal ? unit.text : altText(unit.text)
      const inLink = unit.parents?.some(wrap => wrap.tag === 'a')
      let text = unit.code ? '<code>' + escape(value) + '</code>'
        : unit.literal || inLink ? escape(value) : linkifyHashtags(value, appRoot)
      for (const wrap of [...(unit.parents || [])].reverse()) {
        if (wrap.tag === 'a') {
          const raw = altText(wrap.href)
          const ref = raw.replace(/^\/?#/, '')
          const mentioned = mentionKey(raw)
          const url = mentioned ? '/' + webID(mentioned) : isMessageHash(ref) ? '/' + webID(ref) : safeLinkURL(raw)
          if (url && !url.startsWith('#')) {
            const external = /^https?:\/\//.test(url)
            const title = altText(wrap.title || '')
            text = '<a href="' + escape(url) + '" rel="noreferrer"'
              + (external ? ' target="_blank"' : '')
              + (title ? ' title="' + escape(title) + '"' : '')
              + (mentioned && !unit.code && !unit.literal && value.startsWith('@') ? mentionAttributes(mentioned, ctx) : '') + '>' + text + '</a>'
          }
        } else {
          text = '<' + wrap.tag + '>' + text + '</' + wrap.tag + '>'
        }
      }
      return text
    }).join('')
    const children = block.children ? markdownHTML(block.children, ctx) : ''
    const start = block.tag === 'ol' && Number.isSafeInteger(block.start) ? ' start="' + block.start + '"' : ''
    return '<' + block.tag + start + '>' + inline + children + '</' + block.tag + '>'
  }).join('')
}

function replyContextCard(context, { webID, avatarPaths }, className = '') {
  const avatarPath = avatarPaths?.get(context.id)
  const avatar = context.author ? `<span class="reply-context-avatar" aria-hidden="true">${avatarPath
    ? `<img src="${escape(avatarPath)}" alt="" loading="lazy">`
    : `<span class="reply-context-initials">${escape(Array.from(context.author).slice(0, 2).join('').toUpperCase())}</span>`}</span>` : ''
  return `<a class="reply-context${className ? ' ' + className : ''}" href="/${webID(context.id)}">${avatar}<span class="reply-context-copy"><span class="reply-context-head"><span class="reply-context-name">${context.author ? 'Replying to ' + escape(context.author) : 'Replying to a message'}</span>${context.parentEdited ? '<span>Parent edited</span>' : ''}${context.parentChanged ? '<span>Changed since this reply</span>' : ''}</span>${context.excerpt ? `<span class="reply-context-excerpt">${escape(context.excerpt)}</span>` : ''}</span></a>`
}

function gitCard(post, ctx) {
  const links = gitCardLinks(post)
  if (!links) return null
  const appLink = href => escape(ctx.appHref(href.slice(1)))
  const name = gitRepositoryDisplayName(links.repo, typeof post.gitRepoName === 'string' && post.gitRepoName.trim()
    || (post.parsed.type === 'git-repo' && post.parsed.name.trim()) || 'Repository ' + links.id.slice(0, 12))
  const push = gitCardType(post.parsed) === 'Git push' || !gitCardType(post.parsed)
  const destination = '<span class="git-destination"><a href="' + appLink(links.repository) + '">' + escape(name) + '</a>'
    + (links.ref ? '<span class="git-branch" title="' + escape(links.ref) + '">' + gitBranchIcon + '<span>' + escape(links.ref.replace(/^refs\/heads\//, '')) + '</span></span>' : '') + '</span>'
  const { commits, count } = gitFeedRows(post, links)
  const rows = items => '<ul class="git-commit-rows">' + items.map(({ hash, subject }) => {
    const href = appLink('#git/' + links.repo + '/commit?rev=' + hash)
    return '<li class="git-feed-row"><span class="git-commit-icon">' + gitCommitIcon + '</span><a class="git-feed-commit" href="' + href + '" title="Open exact commit">'
      + '<span>' + escape(subject || 'View commit') + '</span></a><span class="git-commit-actions">'
      + '<button type="button" class="git-commit-action git-commit-hash" data-copy="' + escape(hash) + '" data-copy-label="Copy commit hash" title="Copy full commit hash" aria-label="Copy full commit hash ' + escape(hash) + '"><code>' + escape(hash.slice(0, 7)) + '</code>' + copyIcon + '</button>'
      + '<a class="git-commit-action" href="' + href + '" title="View commit diff" aria-label="View diff for commit ' + escape(hash) + '">' + gitDiffIcon + '<span>Diff</span></a></span></li>'
  }).join('') + '</ul>'
  const body = (includeDestination) => '<div class="git-feed-body">' + (includeDestination ? destination : '')
      + (commits.length ? '<div class="git-commit-list">' : '')
      + (count > 1 ? '<div class="git-batch-heading"><strong>' + count + ' commits</strong>'
        + (links.comparison ? '<a href="' + appLink(links.comparison) + '">Compare push</a>' : '') + '</div>' : '')
      + (commits.length ? rows(commits.slice(0, 3)) : '')
      + (commits.length > 3 ? '<details class="git-more"><summary><span class="git-more-label">Show ' + (commits.length - 3) + ' more</span><span class="git-fewer-label">Show fewer commits</span></summary>' + rows(commits.slice(3)) + '</details>' : '') + (commits.length ? '</div>' : '') + '</div>'
  return {
    push, destination, commits, count, links,
    byline: push ? '<span class="git-byline-arrow" aria-label="pushed to">→</span>' + destination : '',
    body: body(!push), compactBody: body(false),
    description: commits[0]?.subject || (commits.length ? 'View commit ' + commits[0].hash.slice(0, 7) : name),
  }
}

function card(post, ctx, depth = null, gitGroup = null) {
  const { webID, imagePaths, appHref, appRoot, canonicalOrigin, playbackPaths, posterPaths, avatarPaths, authorProfiles, sitePage, shareLinks } = ctx
  const author = nameOf(post, authorProfiles)
  const credits = publicationCredits(post)
  const git = gitCard(post, ctx)
  const initials = Array.from(author).slice(0, 2).join('').toUpperCase()
  const date = new Date(post.timestamp)
  const playable = isAndFSPlayableMedia(post.parsed)
  const tag = post.parsed.type === 'video' ? 'video' : 'audio'
  const kind = tag === 'video' ? 'Video' : 'Audio'
  const label = escape(post.parsed.media_name || kind)
  const path = playbackPaths.get(post.id)
  const posterPath = posterPaths?.get(post.id)
  const inline = tag === 'video' ? ' playsinline' : ''
  const size = tag === 'video' && post.parsed.media_size > 0 ? ' · ' + formatBytes(post.parsed.media_size) : ''
  const player = path ? `<div class="playback playback-${tag}"><span class="playback-label">${label}${size}</span><${tag} controls${inline}${posterPath ? ` poster="${escape(posterPath)}"` : ''} preload="${posterPath ? 'none' : 'metadata'}" src="${escape(path)}${tag === 'video' && !posterPath ? '#t=0.1' : ''}" aria-label="${label}"></${tag}></div>`
    : playable ? `<p>${label} (${kind} unavailable)</p>` : ''
  const body = playable ? attachmentDisplayBody(post.parsed) : post.parsed.body
  const formatted = parseMessageBody(body)
  const inlineIndex = playable ? formatted.findIndex(block => isInlinePlayableBlock(block, post.parsed)) : -1
  const renderedBody = inlineIndex >= 0
    ? markdownHTML(formatted.slice(0, inlineIndex), ctx) + player + markdownHTML(formatted.slice(inlineIndex + 1), ctx)
    : markdownHTML(formatted, ctx) + (post.parsed.media_inline === 'playable' ? '' : player)
  const avatarPath = avatarPaths?.get(post.id)
  const avatar = avatarPath
    ? `<img src="${escape(avatarPath)}" alt="" loading="lazy">`
    : escape(initials)
  const staticHref = '/' + webID(post.id)
  const shareURL = shareLinks?.get(post.id) || canonicalOrigin + staticHref
  const interactHref = (action, target = post.id) => sitePage || appRoot === '/app'
    ? '/app?interact=' + action + '#' + target
    : appHref(target).replace('#', (appHref(target).includes('?') ? '&' : '?') + 'interact=' + action + '#')
  const replyHref = interactHref('reply')
  const replyCount = post.replyCount || 0
  const { reactions = [], reposts = [] } = post.activity || {}
  const reposter = reposts[0]
  const chips = reactions.slice(0, 3).map(([emoji, rows]) => {
    const people = rows.slice(0, 3)
    const preview = escape(reactionPreview(people.map(row => nameOf(row, authorProfiles)), rows.length))
    const faces = people.map(row => {
      const src = avatarPaths?.get(row.id)
      const initials = Array.from(nameOf(row, authorProfiles).trim()).slice(0, 2).join('').toUpperCase()
      return `<span class="reaction-face">${src ? `<img src="${escape(src)}" alt="" loading="lazy">` : escape(initials)}</span>`
    }).join('')
    return `<details class="reaction-chip-details" name="reactions-${webID(post.id)}"><summary class="reaction-chip" data-activity-emoji="${escape(emoji)}" aria-label="View who reacted with ${escape(emoji)}, ${rows.length}. ${preview}">
      <span>${escape(emoji)}</span><span class="reaction-faces" aria-hidden="true">${faces}</span>${rows.length > 1 ? `<span class="reaction-total">${rows.length}</span>` : ''}
      <span aria-hidden="true" class="reaction-preview">${escape(emoji)} ${preview}</span></summary>
      <div class="reaction-who"><strong>${escape(emoji)} · ${rows.length}</strong>${rows.map(row =>
        `<a class="card-menu-link" href="/${webID(row.author)}">${escape(nameOf(row, authorProfiles))}</a>`).join('')}</div></details>`
  }).join('') + (reactions.length > 3 ? `<details class="reaction-chip-details"><summary class="reaction-chip" aria-label="View ${reactions.length - 3} more reaction types"><span>+${reactions.length - 3}</span></summary><div class="reaction-who">${reactions.slice(3).map(([emoji, rows]) => `<span class="card-menu-link">${escape(emoji)} · ${rows.length}</span>`).join('')}</div></details>` : '')
  const compact = n => n > 99 ? '99+' : n || ''
  const { entries, filters, emojis } = activityPanel(post.activity, post.directReplies)
  const buttons = (options, label) => `<div class="activity-filters" role="group" aria-label="${label}" hidden>${options.map(([key, count]) =>
    `<button type="button" aria-pressed="${key === 'All'}" data-filter="${escape(key)}">${escape(key)} ${count}</button>`).join('')}</div>`
  const activity = entries.length ? `<div class="activity-panel">${buttons(filters, 'Activity type')}${buttons(emojis, 'Reaction emoji')}
    <div class="activity-rows">${entries.map(({ kind, row, emoji }) => {
      const name = nameOf(row, authorProfiles)
      const src = avatarPaths?.get(row.id)
      const avatar = src ? `<img loading="lazy" alt="" src="${escape(src)}">` : escape(clip(name, 2).toUpperCase())
      const excerpt = kind === 'Replies' || kind === 'Quotes'
        ? `<a class="activity-excerpt" href="/${webID(row.id)}">${escape(clip(post.activityBody?.(row) ?? row.parsed.body, 160) || 'View message')}</a>` : ''
      return `<div class="activity-row" data-kind="${kind}" data-emoji="${escape(emoji)}">
        <a href="/${webID(row.author)}"><span class="avatar" aria-hidden="true">${avatar}</span><strong>${escape(name)}</strong></a>
        <span>${escape(emoji || activityLabels[kind])}</span><time datetime="${new Date(row.timestamp).toISOString()}">${human(row.timestamp)}</time>${excerpt}</div>`
    }).join('')}</div></div>` : ''
  const quote = post.parsed.type === 'quote' ? `<a class="quoted-post" href="/${webID(post.parsed.target)}">${post.quoted ? escape(nameOf(post.quoted,authorProfiles) + ' · ' + post.quoted.parsed.body.slice(0,180)) : 'View original post'}</a>` : ''
  const context = post.replyContext
  const versions = post.versions || []
  const history = versions.length ? `<details class="card-menu-item"><summary>Edit history</summary><ol class="edit-history">${[...versions, post].map(version => `<li><p class="muted"><time datetime="${new Date(version.timestamp).toISOString()}">${human(version.timestamp)}</time> · <a href="/${ctx.webID(version.author)}">${escape(version.parsed.name || version.author.slice(0, 12))}</a>${version === post ? ' · Original' : ''}${post.conflicts?.has(version.id) ? ' · Conflicting save' : ''}</p><div class="body">${markdownHTML(parseMessageBody((version === post ? post.originalBody : version.parsed.body) || ''), ctx)}</div></li>`).join('')}</ol></details>` : ''
  const footer = `${chips ? `<div class="reaction-strip" role="group" aria-label="Post reactions">${chips}</div>` : ''}<footer class="card-actions">
    <a class="card-action" aria-label="Reply" href="${escape(replyHref)}">${replyIcon}${compact(replyCount)}</a>
    <details class="card-menu reactions"><summary aria-label="View post activity">${reactIcon}</summary>
      <div class="card-menu-body"><strong tabindex="-1">Post activity</strong>${activity || '<p>No activity yet.</p>'}<a class="card-menu-link react-prompt" href="${escape(interactHref('react'))}">React — create a keypair</a></div></details>
    <details class="card-menu repost-menu"><summary aria-label="Repost or quote">${repeatIcon}</summary><div class="card-menu-body"><a class="card-menu-link" href="${escape(interactHref('repost'))}">Repost — create a keypair</a><a class="card-menu-link" href="${escape(interactHref('quote'))}">Quote — create a keypair</a></div></details>
    <button class="card-action" type="button" data-share-url="${escape(shareURL)}" data-share-kind="post" aria-haspopup="dialog" aria-label="Share message" title="Share message">${shareIcon}</button>
    <details class="card-menu more-menu"><summary aria-label="More message actions">${ellipsisIcon}</summary><div class="card-menu-body"><a class="card-menu-link" href="${escape(staticHref)}">${replyCount} ${replyCount === 1 ? 'reply' : 'replies'}</a><button class="card-menu-link" data-open-activity hidden>Post activity</button>${history}<details class="card-menu-item"><summary>Raw</summary><pre class="raw">${escape(post.rawSignature || post.signature)}\n\n${escape(post.rawContent || post.content)}</pre></details><a class="card-menu-link" href="${escape(appHref(post.id))}">Open in app</a></div></details>
  </footer>`
  // Profile/feed lists show pushes as two-line rows (app parity); the
  // permalink thread keeps the full card. A no-JS details expander
  // reveals commits, reactions, and the social footer in place.
  if (git && depth === null && !reposter) {
    const head = git.commits[0]
    const commitHref = head && escape(ctx.appHref('git/' + git.links.repo + '/commit?rev=' + head.hash))
    const groupClass = gitGroup
      ? ' git-group-' + (gitGroup.first ? 'first' : gitGroup.last ? 'last' : 'middle') : ''
    const reactionSummary = reactions.length
      ? '<span class="git-compact-reactions" aria-label="Reactions">'
        + reactions.slice(0, 3).map(([emoji, rows]) => '<span>' + escape(emoji) + (rows.length > 1 ? ' ' + rows.length : '') + '</span>').join('') + '</span>' : ''
    return `<article class="card git-compact-row${groupClass}">
    <div class="git-compact-lines">
      <div class="git-compact-line1">
        <a class="avatar git-compact-avatar" href="/${webID(post.author)}" tabindex="-1" aria-hidden="true">${avatar}</a>
        <a class="git-compact-author" href="/${webID(post.author)}">${escape(author)}</a>
        <span class="git-byline-arrow" aria-label="${post.parsed.type === 'git-repo' ? 'repository' : 'published to'}">→</span>${git.destination}
        <span aria-hidden="true">·</span>
        <a class="git-compact-time" href="${escape(staticHref)}" aria-label="Posted ${escape(date.toUTCString())}"><time datetime="${date.toISOString()}" title="${date.toISOString()}">${human(post.timestamp)}</time></a>
        ${reactionSummary}${replyCount ? `<span class="git-compact-reactions">${replyCount} ${replyCount === 1 ? 'reply' : 'replies'}</span>` : ''}
      </div>
      <div class="git-compact-line2">
        ${head ? `<span class="git-commit-icon">${gitCommitIcon}</span><a class="git-compact-subject" href="${commitHref}" title="${escape(head.subject || 'View commit')}">${escape(head.subject || 'View commit')}</a>`
          : post.gitPending ? '<span role="status" class="git-compact-subject">Revision pending recovery</span>'
          : '<a class="git-compact-subject" href="' + escape(ctx.appHref(git.links.repository.slice(1))) + '">' + escape(typeof post.parsed.description === 'string' && post.parsed.description.trim() || 'View repository') + '</a>'}
        ${post.gitPending && head ? '<span role="status" class="git-compact-pending">pending recovery</span>'
          : git.count > 1 ? `<span class="git-compact-more">+${git.count - 1} ${git.count === 2 ? 'commit' : 'commits'}</span>` : ''}
        ${head ? `<a class="git-compact-hash" href="${commitHref}" title="Open exact commit">${escape(head.hash.slice(0, 7))}</a><a class="git-compact-diff" href="${commitHref}" aria-label="View diff for commit ${escape(head.hash)}">Diff</a>` : ''}
      </div>
    </div>
    <details class="git-compact-details">
      <summary class="git-compact-expand" aria-label="Expand push details">${chevronRightIcon}</summary>
      <div class="git-compact-expanded"><div class="body">${git.compactBody}</div>${footer}</div>
    </details>
  </article>`
  }
  return `<article class="card">${reposter ? `<div class="repost-attribution">
    <span class="repost-attribution-icon">${repeatIcon}</span>
    <span><a href="/${webID(reposter.author)}">${escape(nameOf(reposter, authorProfiles))}</a>${reposts.length > 1 ? ' and ' + (reposts.length - 1) + ' more' : ''} reposted</span>
  </div>` : ''}<header class="card-header">
    <a class="avatar" href="/${webID(post.author)}" tabindex="-1" aria-hidden="true">${avatar}</a>
    <div class="card-byline"><div class="${git?.byline ? 'git-push-byline' : ''}"><a class="author" href="/${webID(post.author)}">${escape(author)}</a>${git?.byline || ''}${post.contributors?.length ? `<span class="collaborators"> with ${post.contributors.map(key =>
      `<a href="/${webID(key)}">${escape(authorProfiles[key]?.name || key.slice(0, 12))}</a>`).join(', ')}</span>` : ''}${credits.length ? `<span class="collaborators"> with ${credits.map(credit =>
      `<a href="/${webID(credit.author)}">${escape(credit.name)}</a>`).join(', ')}</span>` : ''}</div>
    <span class="card-meta"><a class="date" href="${escape(staticHref)}" aria-label="Posted ${escape(date.toUTCString())}"><time datetime="${date.toISOString()}" title="${date.toISOString()}">${human(post.timestamp)}</time></a>${post.edited ? ' · <span class="edited">Edited</span>' : ''}${post.recipient ? ` · <a class="recipient" href="/${webID(post.recipient.id)}">To ${escape(post.recipient.name)}</a>` : ''}</span></div>
    ${context && (depth === null || depth > 1 || depth === 0) ? replyContextCard(context, ctx, 'reply-context-header') : ''}
  </header>${context && (depth === null || depth > 1 || depth === 0) ? replyContextCard(context, ctx, 'reply-context-below') : ''}<div class="body">${git ? git.body : renderedBody}${quote}</div>
  ${footer}</article>`
}

function threadItem(post, depth, ctx) {
  const capped = Math.min(depth, 3)
  return `<li>${depth ? `<div class="thread-child depth-${capped}">` : ''}${card(post, ctx, depth)}${depth ? '</div>' : ''}</li>`
}

function bar(ctx, id) {
  const { appHref, appRoot, homepage, canonicalOrigin } = ctx
  const siteName = siteNameOf(canonicalOrigin)
  return `<header class="bar"><div>
<a class="bar-brand" href="/" aria-label="${escape(siteName)} home">${mark}<span>${escape(siteName)}</span></a>
<nav class="bar-nav" aria-label="Static navigation">
<a class="bar-link" href="${escape(appRoot)}">Feed</a>
<a class="bar-icon" href="${escape(appRoot + '#about')}" aria-label="About" title="About">${infoIcon}</a>
<form class="bar-search" data-search-form data-app-root="${escape(appRoot)}" role="search">
<label class="sr-only" for="share-search">Search</label>
${searchIcon}<input id="share-search" type="search" name="q" placeholder="Search" autocomplete="off">
</form>
<button class="bar-icon" type="button" data-theme-toggle aria-label="Toggle theme" title="Cycle Light, Dark, and Soft Monokai">${themeIcon}</button>
<a class="bar-signin" href="${escape(homepage || appRoot === '/app' ? '/app?interact=signin' + (id ? '#' + id : '') : appHref(id).replace('#', (appHref(id).includes('?') ? '&' : '?') + 'interact=signin#'))}">${signInIcon}<span>Sign in</span></a>
</nav></div></header>`
}

// One modal for every card, including cards appended by pagination.
function shareDialog() {
  return `<dialog class="share-dialog static-share-dialog" data-share-dialog aria-labelledby="share-dialog-title">
    <button type="button" class="share-dialog-close" aria-label="Close">${icon(['M18 6 6 18', 'M6 6l12 12'])}</button>
    <h2 id="share-dialog-title">Share message</h2>
    <div class="share-dialog-fields">
      <label for="share-dialog-link">Share link</label>
      <input id="share-dialog-link" readonly>
      <div class="share-dialog-actions"><button type="button" data-share-copy>Copy link</button><button type="button" data-share-show-qr>${qrIcon} QR code</button></div>
    </div>
    <div data-share-code hidden></div>
    <p role="status" aria-atomic="true" class="sr-only"></p>
  </dialog>`
}

export function renderShareNotFound({ canonicalOrigin, appHref, homepageAuthor }) {
  const siteName = siteNameOf(canonicalOrigin)
  const appRoot = homepageAuthor ? '/app' : '/'
  const ctx = { appHref, appRoot, canonicalOrigin, homepage: Boolean(homepageAuthor) }
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Not found on ${escape(siteName)}</title>
${headIcons}
<link rel="stylesheet" href="/public-share.css">
<script type="module" src="/client/ui/share-actions.js"></script>
</head><body>
${bar(ctx, '')}
<main><section class="card"><h1>Public item not found</h1>
<p class="muted">This post or profile isn’t in this server’s public archive. It may exist on another node or in the app.</p>
<p><a class="join-button" href="${escape(appRoot)}">Open ANProto App ${appIcon}</a></p></section></main>
</body></html>`
}

export function renderSharePage({ canonicalOrigin, canonical, shareLinks = new Map(), id, post, profile, ancestors = [], replies = [], repliesTotal = replies.length, missingParent = false, items, nextBefore = null, authorProfiles = {}, webID, appHref, homepage, sitePage, browserDatabase, previewImage, imagePaths, playbackPaths, posterPaths, avatarPaths, profileAvatar, profileBackground, authorAvatar }) {
  const siteName = siteNameOf(canonicalOrigin)
  const appRoot = homepage || sitePage ? '/app' : '/'
  const ctx = { webID, imagePaths, appHref, appRoot, canonicalOrigin, playbackPaths, posterPaths, avatarPaths, authorProfiles, sitePage, shareLinks }
  const name = nameOf(post || profile, authorProfiles)
  const parsed = (post || profile).parsed
  const body = !post ? parsed.bio : isAndFSPlayableMedia(parsed) ? attachmentDisplayBody(parsed) : parsed.body
  const blocks = parseMessageBody(body || '')
  // Social cards display title, description and domain together. Put the
  // author in the card title and the post/bio in its description only once.
  // Photo captions remain accessible in the image alt field, and provide a
  // useful description for image-only posts rather than repeating prose.
  const description = (post && clip(gitCard(post, ctx)?.description, 200)) || clip(textFrom(blocks), 200) ||
    clip(altText(previewImage?.alt) || textFrom(blocks, true), 200)
  const socialTitle = clip(name, 100)
  const socialDescription = description || (post
    ? previewImage && !isAndFSPlayableMedia(parsed) ? 'Photo post' : isAndFSPlayableMedia(parsed)
      ? (parsed.type === 'video' ? 'Video post' : 'Audio post') : 'ANProto post'
    : 'ANProto profile')
  const title = homepage ? clip(name, 100)
    : post ? clip(name, 60) + (description ? ': ' + clip(description, 80) : '') + ' on ' + siteName
    : clip(name, 100) + ' on ' + siteName
  const image = previewImage?.path ? canonicalOrigin + previewImage.path
    : authorAvatar ? canonicalOrigin + authorAvatar
    : profileAvatar ? canonicalOrigin + profileAvatar
    : canonicalOrigin + '/anproto-app-512.png?v=2'
  const imageAlt = altText(previewImage?.alt) || (!post ? name : siteName)
  const hasProfileBackground = isProfileBackground(profile?.parsed.background)
  const profileAvatarImage = profileAvatar
    ? `<img src="${escape(profileAvatar)}" alt="" loading="lazy">`
    : escape(Array.from(name).slice(0, 2).join('').toUpperCase())
  const followHref = homepage || sitePage ? '/app?interact=follow#' + id : appHref(id).replace('#', (appHref(id).includes('?') ? '&' : '?') + 'interact=follow#')
  const privateAdvertisement = authorProfiles[id]?.private
  const privateControls = privateAdvertisement && privateAdvertisement.accepts !== 'none'
    ? `<a class="profile-follow" href="${escape(appHref(id))}">Message</a>`
    : ''
  const shortKey = id.slice(0, 8) + '…' + id.slice(-5)
  const profileShareURL = shareLinks.get(id) || canonicalOrigin + '/' + webID(id)
  const olderHref = nextBefore
    ? (homepage ? '/?before=' : '/' + webID(id) + '?before=') + encodeURIComponent(nextBefore) : null
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<link rel="canonical" href="${escape(canonical)}">
${headIcons}
<link rel="stylesheet" href="/public-share.css">
<meta property="og:type" content="website"><meta property="og:site_name" content="${escape(siteName)}">
<meta name="description" content="${escape(socialDescription)}">
<meta property="og:title" content="${escape(socialTitle)}"><meta property="og:description" content="${escape(socialDescription)}">
<meta property="og:url" content="${escape(canonical)}"><meta property="og:image" content="${escape(image)}">
<meta property="og:image:alt" content="${escape(imageAlt)}"><meta name="twitter:card" content="${previewImage ? 'summary_large_image' : 'summary'}">
<meta name="twitter:title" content="${escape(socialTitle)}"><meta name="twitter:description" content="${escape(socialDescription)}"><meta name="twitter:image" content="${escape(image)}">
${homepage ? `<meta name="apds-browser-database" content="${escape(browserDatabase || 'wiredove-shadcn-preview-archive')}"><script type="module" src="/client/ui/share-home.js"></script>` : ''}
<link rel="stylesheet" href="/client/ui/image-gallery.css"><script type="module" src="/client/ui/share-gallery.js"></script>
<script type="module" src="/client/ui/share-actions.js"></script>
<script type="module" src="/client/ui/share-mentions.js"></script>
${[...playbackPaths.values()].some(Boolean) ? '<script type="module" src="/client/ui/share-video.js"></script>' : ''}
${olderHref ? '<script type="module" src="/client/ui/share-pagination.js"></script>' : ''}
</head><body>
${bar(ctx, id)}
<main>
${post ? `<h1 class="sr-only">Thread</h1><ol aria-label="Thread" class="thread-replies">${missingParent ? '<li class="muted"><a href="/' + webID(post.replyContext.id) + '">Parent message unavailable</a></li>' : ''}${ancestors.map((ancestor, index) => threadItem(ancestor, index, ctx)).join('')}${threadItem(post, ancestors.length, ctx)}${replies.map(reply => threadItem(reply, ancestors.length + (reply.depth || 1), ctx)).join('')}</ol>${repliesTotal > replies.length ? `<p class="muted">Showing the first ${replies.length} of ${repliesTotal} replies. <a href="${escape(appHref(id))}">Open in app</a> for the full thread.</p>` : ''}`
      : `<section class="card profile">${hasProfileBackground ? `<div class="profile-cover-frame">${profileBackground ? `<img class="profile-cover-image" src="${escape(profileBackground)}" alt="" decoding="async">` : ''}</div>` : ''}<header class="profile-header profile-layout${hasProfileBackground ? ' profile-layout--covered' : ''}"><a class="avatar profile-avatar" href="/${webID(profile.author)}" tabindex="-1" aria-hidden="true">${profileAvatarImage}</a><div class="profile-heading profile-identity"><h1>${escape(name)}</h1><div class="profile-key-row"><code class="key" title="${escape(id)}">${escape(shortKey)}</code><button class="profile-copy-key" type="button" data-copy="${escape(id)}" data-copy-label="Copy public key" aria-label="Copy public key" title="Copy public key">${copyIcon}</button></div></div><div class="profile-controls"><a class="profile-follow" href="${escape(followHref)}">Follow</a>${privateControls}<div class="profile-share-controls"><button class="card-action" type="button" data-share-url="${escape(profileShareURL)}" data-share-kind="profile" aria-haspopup="dialog" aria-label="Share profile" title="Share profile">${shareIcon} Share</button><button class="card-action profile-qr" type="button" data-share-url="${escape(profileShareURL)}" data-share-kind="profile" data-share-qr aria-haspopup="dialog" aria-label="Profile QR code" title="Profile QR code">${qrIcon}</button></div></div></header>
      ${typeof profile.parsed.bio === 'string' ? '<div class="body profile-bio">' + markdownHTML(parseMessageBody(profile.parsed.bio), ctx) + '</div>' : ''}
      ${(profile.parsed.links || []).length ? `<ul class="profile-links" aria-label="Profile links">${profile.parsed.links.map(({ url, label }) =>
        `<li><a href="${escape(url)}" target="_blank" rel="noopener noreferrer">${escape(label)} ${arrowUpRightIcon}</a></li>`).join('')}</ul>` : ''}
      </section><section class="card join-card"><div><div class="join-heading"><h2>Join the conversation</h2><span class="anproto-help"><button type="button" aria-label="About ANProto" aria-describedby="anproto-explanation">${helpIcon}</button><span id="anproto-explanation" role="tooltip">ANProto uses public keys and signatures to verify who created a post. Your private key lets you sign your own posts.</span></span></div><p>Follow ${escape(name)}, reply to posts, and share your own in the ANProto App.</p></div><a class="join-button" href="${escape(followHref)}">Open ANProto App ${appIcon}</a></section><div class="profile-posts" data-profile-posts>${(() => { const groups = gitPushGroups(items); return items.map(item => card(item, ctx, null, groups.get(item.id))).join('') })()}</div>${olderHref ? `<p class="load-older" data-profile-pagination><a class="join-button" href="${escape(olderHref)}">Load older posts</a><span role="status"></span></p>` : ''}`}
</main>${shareDialog()}</body></html>`
}
