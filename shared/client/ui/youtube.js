// Strict allowlist parser for standalone YouTube URLs in post bodies.
// Returns null for anything else. The embed URL is only loaded after the
// reader taps the facade, so viewing a post makes no request to Google.
const HOSTS = new Set([
  'youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com',
  'youtube-nocookie.com', 'www.youtube-nocookie.com',
]);

export function parseYouTubeURL(value) {
  let url;
  try { url = new URL(String(value).trim()); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  const host = url.hostname.toLowerCase();
  let id = null;
  let shorts = false;
  if (host === 'youtu.be') {
    id = url.pathname.slice(1);
  } else if (HOSTS.has(host)) {
    if (url.pathname === '/watch') id = url.searchParams.get('v');
    else {
      const match = /^\/(shorts|live|embed|v)\/([^/]+)$/.exec(url.pathname);
      if (match) { shorts = match[1] === 'shorts'; id = match[2]; }
    }
  } else return null;
  if (!/^[A-Za-z0-9_-]{11}$/.test(id || '')) return null;
  const rawStart = url.searchParams.get('t') || url.searchParams.get('start') || '';
  const startMatch = /^(?:(\d+)h)?(?:(\d+)m)?(\d+)s?$/.exec(rawStart);
  const start = startMatch
    ? (+(startMatch[1] || 0)) * 3600 + (+(startMatch[2] || 0)) * 60 + (+startMatch[3])
    : 0;
  return {
    id,
    start,
    shorts,
    embed: `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0${start ? `&start=${start}` : ''}`,
  };
}

// A paragraph whose only content is one bare/autolinked YouTube URL (the
// link text is the URL itself) becomes a player. Inline links in prose and
// markdown links with custom text stay plain links.
export function standaloneYouTube(units) {
  const meaningful = (units || []).filter(unit => unit.code || unit.br || unit.text?.trim());
  if (meaningful.length !== 1) return null;
  const [unit] = meaningful;
  if (unit.code || unit.br || unit.literal) return null;
  const href = unit.parents?.find(wrap => wrap.tag === 'a')?.href;
  const text = (unit.text || '').trim();
  if (href && href !== text.replaceAll('&amp;', '&')) return null;
  return parseYouTubeURL(href || text);
}

export function createYouTubeFacade(doc, video) {
  const button = doc.createElement('button');
  button.type = 'button';
  button.className = 'youtube-embed' + (video.shorts ? ' youtube-embed-shorts' : '');
  button.dataset.youtubeEmbed = video.embed;
  button.setAttribute('aria-label', 'Play YouTube video (loads from YouTube)');
  const play = doc.createElement('span');
  play.className = 'youtube-embed-play';
  play.setAttribute('aria-hidden', 'true');
  const label = doc.createElement('span');
  label.className = 'youtube-embed-label';
  label.textContent = 'Play YouTube video';
  button.append(play, label);
  button.addEventListener('click', () => button.replaceWith(createYouTubeFrame(doc, video.embed, video.shorts)));
  return button;
}

export function createYouTubeFrame(doc, embed, shorts = false) {
  const frame = doc.createElement('iframe');
  frame.className = 'youtube-embed-frame' + (shorts ? ' youtube-embed-shorts' : '');
  frame.src = embed;
  frame.title = 'YouTube video player';
  frame.loading = 'lazy';
  frame.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share';
  frame.allowFullscreen = true;
  // Static pages send Referrer-Policy: no-referrer, which makes YouTube
  // return Error 153. strict-origin sends only the site origin, no path.
  frame.referrerPolicy = 'strict-origin-when-cross-origin';
  return frame;
}
