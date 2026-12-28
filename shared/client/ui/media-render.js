import { createImageGallery } from './image-gallery.js';
import { andfsSource, playableBlob, readAndFSBlob, readAndFSMedia } from '../andfs.js';
import { formatBytes } from './format.js';
import { verifiedImageSource } from './image-source.js';
import { fitPlayer, isBlankImage, measureBars, trimBars } from './video-frame.js';

const disposers = new WeakMap();
export const registerMediaDisposer = (element, dispose) => disposers.set(element, dispose);
export function disposeMedia(container) {
  for (const wrap of container.querySelectorAll('.media-post')) disposers.get(wrap)?.();
}

// Attachments up to this size are also kept on the device after playing, so
// they replay offline and can be served to peers.
const keepBytes = 32 * 1024 * 1024;

// Audio and video cost one small poster until the reader asks to play them.
function renderPlayable(yaml, container, options) {
  const doc = container.ownerDocument;
  const video = yaml.type === 'video';
  const name = yaml.media_name || (video ? 'Video' : 'Audio');
  const wrap = doc.createElement('div');
  wrap.className = 'media-post';
  const load = doc.createElement('button');
  load.type = 'button';
  load.className = 'media-load media-load-' + yaml.type;
  const icon = doc.createElement('span');
  icon.className = 'media-load-play'; icon.setAttribute('aria-hidden', 'true');
  const label = doc.createElement('span');
  label.className = 'media-load-label';
  label.textContent = name + (yaml.media_size > 0 ? ' · ' + formatBytes(yaml.media_size) : '');
  load.setAttribute('aria-label', 'Play ' + label.textContent);
  load.append(icon, label);
  const status = doc.createElement('div');
  status.className = 'media-status'; status.setAttribute('role', 'status');
  wrap.append(load, status);
  container.append(wrap);
  const controller = new AbortController();
  const { signal } = controller;
  let observer, objectURL, player, posterURL, bars, dimensions, nativeStill, playingStaged, skipStaged;
  disposers.set(wrap, () => {
    controller.abort(); observer?.disconnect();
    player?.removeAttribute('src'); player?.load();
    if (objectURL) URL.revokeObjectURL(objectURL);
    releaseStill();
    if (posterURL) URL.revokeObjectURL(posterURL);
  });

  function releaseStill() {
    if (!nativeStill) return;
    nativeStill.remove(); nativeStill.removeAttribute('src'); nativeStill.load();
    nativeStill = null;
  }
  // Without a usable poster, a paused player shows the video's first frame. It
  // loads only the verified chunks that needs, and unlike a canvas copy it works
  // in browsers that copy video frames as black.
  // A copy on this device can be unreadable, so the stream is always next.
  async function showNativeStill() {
    const staged = await options.resolveLocalMedia?.(yaml.andfs)?.catch(() => null);
    if (staged) posterURL = URL.createObjectURL(playableBlob(staged));
    const sources = [
      async () => posterURL,
      async () => options.openStream?.(yaml, andfsSource(yaml, options.baseURL), signal),
    ];
    const showNext = async () => {
      releaseStill();
      if (!sources.length) { console.warn('No still available for video', yaml.andfs); return; }
      const src = await sources.shift()().catch(() => null);
      if (signal.aborted || load.disabled || !load.isConnected) return;
      if (!src) return showNext();
      nativeStill = doc.createElement('video');
      nativeStill.className = 'media-load-poster';
      nativeStill.muted = true; nativeStill.playsInline = true; nativeStill.preload = 'metadata';
      nativeStill.tabIndex = -1; nativeStill.setAttribute('aria-hidden', 'true');
      const still = nativeStill;
      still.addEventListener('error', () => { if (still === nativeStill) void showNext(); }, { once: true });
      fitPlayer(still);
      still.src = src + '#t=0.1';
      load.prepend(still);
    };
    await showNext();
  }

  if (video) {
    const showPoster = async () => {
      observer?.disconnect();
      const poster = doc.createElement('img');
      poster.className = 'media-load-poster'; poster.alt = '';
      const signed = /^\/?#[A-Za-z0-9_-]{43}$/.test(yaml.poster || '')
        && await verifiedImageSource(yaml.poster, { ...options, maxBytes: 4 * 1024 * 1024 }).catch(() => null);
      if (signal.aborted) return;
      let usable = false;
      if (signed) {
        poster.src = signed;
        usable = await poster.decode().then(() => !isBlankImage(poster, poster.naturalWidth, poster.naturalHeight, doc), () => false);
      }
      if (!usable) {
        // The site's own still is small and needs neither a worker nor a canvas.
        // The player measures its shape itself, since this picture is trimmed.
        const still = options.stillURL?.(yaml);
        if (still) {
          poster.src = still;
          const loaded = await poster.decode().then(() => true, () => false);
          if (signal.aborted) return;
          if (loaded) { load.prepend(poster); return; }
        }
        await showNativeStill();
        return;
      }
      dimensions = { width: poster.naturalWidth, height: poster.naturalHeight };
      bars = measureBars(poster, dimensions.width, dimensions.height, doc);
      const trimmed = await trimBars(poster, bars, doc);
      if (signal.aborted) return;
      if (trimmed) {
        if (posterURL) URL.revokeObjectURL(posterURL);
        poster.src = posterURL = URL.createObjectURL(trimmed);
      }
      load.prepend(poster);
    };
    if (typeof IntersectionObserver === 'undefined') void showPoster();
    else {
      observer = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) void showPoster();
      }, { rootMargin: options.posterMargin ?? '300px' });
      observer.observe(load);
    }
  }

  const useBlob = blob => (objectURL = URL.createObjectURL(blob));
  // Prefer bytes already on this device, then verified streaming. A complete
  // verified download works everywhere else, including from peers.
  const openSource = async () => {
    const staged = !skipStaged && await options.resolveLocalMedia?.(yaml.andfs)?.catch(() => null);
    playingStaged = Boolean(staged);
    if (staged) return useBlob(playableBlob(staged));
    const kept = yaml.media_size <= keepBytes;
    const type = yaml.mime === 'video/quicktime' ? 'video/mp4' : yaml.mime;
    if (kept && options.store) {
      const local = await readAndFSBlob({ ...yaml, mime: type }, { ...options, signal,
        fetchImpl: async () => new Response(null, { status: 404 }) }).catch(() => null);
      if (local) return useBlob(local);
    }
    const stream = await options.openStream?.(yaml, andfsSource(yaml, options.baseURL), signal).catch(() => null);
    if (stream) {
      if (kept && options.store) player.addEventListener('canplaythrough', () => {
        void readAndFSMedia(yaml, { ...options, signal }).catch(() => {});
      }, { once: true });
      return stream;
    }
    // Large files stay out of the browser's record database.
    const store = kept || !options.store ? options.store : { get: id => options.store.get(id), put: async () => {} };
    return useBlob(await readAndFSBlob({ ...yaml, mime: type }, { ...options, store, signal,
      onProgress: done => { status.textContent = 'Loading ' + Math.floor(done * 100) + '%'; } }));
  };
  load.addEventListener('click', async () => {
    if (load.disabled) return;
    load.disabled = true;
    status.classList.remove('error'); status.textContent = 'Loading…';
    player = doc.createElement(yaml.type);
    player.className = 'media-player';
    player.controls = true; player.playsInline = true; player.preload = 'auto';
    player.setAttribute('aria-label', name);
    try {
      const src = await openSource();
      if (signal.aborted) return;
      const poster = load.querySelector('img');
      if (poster) player.poster = poster.src;
      if (video) fitPlayer(player, bars, dimensions);
      player.src = src;
      player.addEventListener('error', () => {
        if (signal.aborted) return;
        if (playingStaged) {
          // The copy on this device is unreadable. Play the published file.
          skipStaged = true; load.disabled = false;
          player.replaceWith(load); load.click();
          return;
        }
        status.classList.add('error');
        if (player.error?.code === 2) {
          status.textContent = 'Playback was interrupted. Please retry.';
          load.disabled = false;
          player.replaceWith(load);
        } else status.textContent = 'This browser cannot play the format. Use the direct link to download it.';
      }, { once: true });
      load.replaceWith(player);
      releaseStill();
      status.textContent = '';
      wrap.dataset.verified = 'true';
      player.focus({ preventScroll: true });
      // Some browsers require a second tap once loading has finished.
      void player.play()?.catch(() => {});
    } catch {
      if (signal.aborted) return;
      status.textContent = 'Media unavailable. Please retry.';
      status.classList.add('error');
      load.disabled = false;
    }
  });
  return true;
}

// One AndFS attachment renderer for website messages and public widgets.
// Playback receives a local object URL only after all blocks pass verification.
export const renderAndFSMedia = (yaml, container, options = {}) => {
  if (!yaml?.andfs || !['image', 'audio', 'video'].includes(yaml.type)) return false;
  if (yaml.type !== 'image') return renderPlayable(yaml, container, options);
  if (!options.inlineImage) {
    const source = yaml.media_url;
    if ([...container.querySelectorAll('anproto-image-gallery')].some(gallery =>
      gallery.items.some(item => item.src === source))) return true;
    const wrap = document.createElement('div');
    wrap.className = 'media-post';
    wrap.append(createImageGallery({ ...options, mediaOptions: options, images: [{ src: source, alt: yaml.media_name || 'Attached image' }], document: container.ownerDocument }));
    container.append(wrap);
    return true;
  }
  const wrap = document.createElement('div');
  wrap.className = 'media-post';
  const status = document.createElement('div');
  status.className = 'media-status';
  status.setAttribute('role', 'status');
  status.textContent = 'Media will load when visible';
  const player = document.createElement('img');
  player.className = 'media-player';
  player.alt = yaml.media_name || 'Attached image';
  wrap.classList.add('media-inline-image');
  player.classList.add('post-image'); player.tabIndex = 0;
  const link = document.createElement('a');
  link.textContent = yaml.media_name || 'Download attachment';
  link.target = '_blank'; link.rel = 'noopener noreferrer';
  const retry = document.createElement('button');
  retry.type = 'button'; retry.textContent = 'Retry media'; retry.hidden = true;
  wrap.append(status, player, link, retry);
  container.append(wrap);
  const controller = new AbortController();
  let observer, objectURL, loading = false, disposed = false;
  disposers.set(wrap, () => {
    disposed = true; controller.abort(); observer?.disconnect();
    player.removeAttribute('src');
    if (objectURL) URL.revokeObjectURL(objectURL);
  });
  try {
    // A gateway URL is a download fallback, never the verified player source.
    const url = new URL(yaml.media_url || `${andfsSource(yaml, options.baseURL)}/#${yaml.andfs}`, options.baseURL || location.href);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Unsafe media URL');
    link.href = url.href;
  } catch { link.remove(); }
  const load = async () => {
    if (loading || disposed || objectURL) return;
    loading = true; retry.hidden = true; observer?.disconnect();
    status.classList.remove('error'); status.textContent = 'Loading media…';
    try {
      const bytes = await readAndFSMedia(yaml, { ...options, signal: controller.signal });
      if (disposed) return;
      objectURL = URL.createObjectURL(new Blob([bytes], { type: yaml.mime || '' }));
      player.src = objectURL;
      link.href = objectURL; link.download = yaml.media_name || yaml.andfs;
      status.textContent = '';
      wrap.dataset.verified = 'true';
    } catch (error) {
      if (disposed) return;
      status.textContent = 'Media unavailable. Please retry.';
      status.classList.add('error'); retry.hidden = false;
    } finally { loading = false; }
  };
  player.addEventListener('error', () => {
    if (objectURL) status.textContent = 'Verified media; this browser could not play the format. Use the download link.';
  });
  retry.addEventListener('click', load);
  if (typeof IntersectionObserver === 'undefined') void load();
  else {
    observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) void load();
    }, { rootMargin: options.rootMargin ?? '300px' });
    observer.observe(wrap);
  }
  return true;
};
