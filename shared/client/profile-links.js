// Data-only helpers: safe to import without booting ANProto App or its storage.
export function normalizeProfileLinks(value, { strict = false } = {}) {
  if (!Array.isArray(value)) {
    if (strict) throw new Error('Links must be a list.');
    return [];
  }
  return value.flatMap((entry, index) => {
    try {
      if (!entry || typeof entry.url !== 'string' || !/^https?:\/\//i.test(entry.url.trim())) throw new Error();
      const url = new URL(entry.url.trim());
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error();
      const label = typeof entry.label === 'string' ? entry.label.trim() : '';
      return [{ label: label || url.hostname, url: url.href }];
    } catch {
      if (strict) {
        const error = new Error(`Link ${index + 1}: enter a full http:// or https:// URL without a username or password.`);
        error.linkIndex = index;
        throw error;
      }
      return [];
    }
  });
}

const services = {
  'github.com': 'github', 'x.com': 'x', 'twitter.com': 'x',
  'bsky.app': 'bluesky', 'bsky.social': 'bluesky',
  'mastodon.social': 'mastodon', 'mastodon.online': 'mastodon',
  'youtube.com': 'youtube', 'youtu.be': 'youtube',
  'instagram.com': 'instagram', 'twitch.tv': 'twitch', 'reddit.com': 'reddit',
};

export function profileLinkService(url) {
  try { return services[new URL(url).hostname.toLowerCase().replace(/^www\./, '')] || 'website'; }
  catch { return 'website'; }
}
