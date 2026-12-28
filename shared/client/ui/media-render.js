import { createImageGallery } from './image-gallery.js';
import { andfsSource, playableBlob, readAndFSBlob, readAndFSMedia, syncAndFSMedia } from '../andfs.js';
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
  let observer, objectURL, player, posterURL, bars, dimensions, nativeStill, pictureRatio, updatePlayerRatio;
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
  // A copy on this device can be unreadable, so the server is always next.
  async function showNativeStill() {
    const staged = await options.resolveLocalMedia?.(yaml.andfs)?.catch(() => null);
    if (staged) posterURL = URL.createObjectURL(playableBlob(staged));
    const sources = [
      async () => posterURL,
      async () => options.serverMedia?.(yaml, signal),
      async () => (await readLibrary()),
    ];
    const showNext = async () => {
      releaseStill();
      if (!sources.length) { console.warn('No still available for video', yaml.andfs); return; }
      let src = await sources.shift()().catch(() => null);
      if (src instanceof Blob) src = posterURL = URL.createObjectURL(src);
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

  function rememberPicture(poster) {
    if (!poster.naturalWidth || !poster.naturalHeight) return;
    pictureRatio = poster.naturalWidth / poster.naturalHeight;
    load.style.setProperty('--picture', String(pictureRatio));
    load.classList.add('media-fitted');
    updatePlayerRatio?.(pictureRatio);
  }

  if (video) {
    const showPoster = async () => {
      observer?.disconnect();
      // Each source gets a new image. After a source change, Firefox still
      // reports the size of the previous picture once decode() resolves.
      const image = src => {
        const next = doc.createElement('img');
        next.className = 'media-load-poster'; next.alt = ''; next.src = src;
        return next;
      };
      let poster;
      const signed = /^\/?#[A-Za-z0-9_-]{43}$/.test(yaml.poster || '')
        && await verifiedImageSource(yaml.poster, { ...options, maxBytes: 4 * 1024 * 1024 }).catch(() => null);
      if (signal.aborted) return;
      let usable = false;
      if (signed) {
        poster = image(signed);
        usable = await poster.decode().then(() => !isBlankImage(poster, poster.naturalWidth, poster.naturalHeight, doc)).catch(() => false);
      }
      if (!usable) {
        // The site's own still is small and needs neither a worker nor a canvas.
        // The player measures its shape itself, since this picture is trimmed.
        const still = options.stillURL?.(yaml);
        if (still) {
          poster = image(still);
          const loaded = await poster.decode().then(() => true, () => false);
          if (signal.aborted) return;
          if (loaded) { rememberPicture(poster); load.prepend(poster); return; }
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
        poster = image(posterURL = URL.createObjectURL(trimmed));
        await poster.decode().catch(() => {});
        if (signal.aborted) return;
      }
      rememberPicture(poster);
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

  const type = yaml.mime === 'video/quicktime' ? 'video/mp4' : yaml.mime;
  const offline = { fetchImpl: async () => new Response(null, { status: 404 }) };
  async function readLibrary() {
    if (!await options.library?.has(yaml.andfs)) return null;
    try { return await readAndFSBlob({ ...yaml, mime: type }, { ...options, ...offline, store: options.library, signal }); }
    catch (error) {
      // The browser may have cleared some blocks. The next sync restores them.
      if (!signal.aborted) await options.library.remove(yaml.andfs);
      throw error;
    }
  }
  const progress = text => done => { if (!signal.aborted) status.textContent = text + ' ' + Math.floor(done * 100) + '%'; };
  const sync = onProgress => syncAndFSMedia(yaml, { ...options, fetchImpl: options.fetchBlock || options.fetchImpl, signal, onProgress });

  // Play verified AndFS blocks already on this device. Otherwise the server
  // starts playback at once while the same blocks sync here for next time.
  const playable = () => [
    { local: true, open: async () => {
      const staged = await options.resolveLocalMedia?.(yaml.andfs);
      return staged && playableBlob(staged);
    } },
    { local: true, open: readLibrary },
    { local: true, open: async () => options.store && yaml.media_size <= keepBytes &&
      readAndFSBlob({ ...yaml, mime: type }, { ...options, ...offline, signal }) },
    { open: async () => options.serverMedia?.(yaml, signal) },
    // Without the server, blocks come from other relays and peers.
    { local: true, last: true, open: async () => {
      if (options.library && await sync(progress('Loading')).catch(() => false)) return readLibrary();
      return readAndFSBlob({ ...yaml, mime: type }, { ...options, signal, onProgress: progress('Loading'),
        fetchImpl: options.fetchBlock || options.fetchImpl,
        // Large files stay out of the browser's record database.
        ...(options.library || yaml.media_size > keepBytes ? { store: { get: async id => options.store?.get(id), put: async () => {} } } : {}) });
    } },
  ];

  async function syncWhilePlaying() {
    if (!options.library || doc.defaultView?.navigator.connection?.saveData) return;
    try {
      const saved = await sync(progress('Syncing to this device'));
      if (signal.aborted) return;
      status.textContent = saved ? 'Synced to this device' : '';
      if (saved) wrap.dataset.verified = 'true';
    } catch (error) {
      if (signal.aborted) return;
      status.textContent = '';
      console.warn('Media sync stopped', yaml.andfs, error);
    }
  }

  async function playNext(sources) {
    let source, value;
    while (!value) {
      source = sources.shift();
      if (!source) throw new Error('Media unavailable');
      value = await source.open().catch(error => { if (source.last) throw error; return null; });
      if (signal.aborted) return;
    }
    const next = doc.createElement(yaml.type);
    next.className = 'media-player';
    next.controls = true; next.playsInline = true; next.preload = 'auto';
    next.setAttribute('aria-label', name);
    const poster = load.querySelector('img');
    if (poster) next.poster = poster.src;
    if (video) updatePlayerRatio = fitPlayer(next, bars, dimensions, pictureRatio || Number(nativeStill?.style.getPropertyValue('--picture')));
    next.addEventListener('error', () => {
      if (signal.aborted || next !== player) return;
      if (source.local && sources.length) {
        // The copy on this device is unreadable. Play the published file.
        next.replaceWith(load);
        void play(sources);
        return;
      }
      status.classList.add('error');
      if (next.error?.code === 2) {
        status.textContent = 'Playback was interrupted. Please retry.';
        load.disabled = false;
        next.replaceWith(load);
      } else status.textContent = 'This browser cannot play the format. Use the direct link to download it.';
    }, { once: true });
    if (!source.local) next.addEventListener('playing', () => void syncWhilePlaying(), { once: true });
    if (objectURL) URL.revokeObjectURL(objectURL);
    objectURL = value instanceof Blob ? URL.createObjectURL(value) : null;
    player = next;
    player.src = objectURL || value;
    load.replaceWith(player);
    releaseStill();
    status.textContent = source.local ? 'Playing from this device' : '';
    if (source.local) wrap.dataset.verified = 'true';
    player.focus({ preventScroll: true });
    // Some browsers require a second tap once loading has finished.
    void player.play()?.catch(() => {});
  }
  async function play(sources) {
    load.disabled = true;
    status.classList.remove('error'); status.textContent = 'Loading…';
    try { await playNext(sources); }
    catch {
      if (signal.aborted) return;
      status.textContent = 'Media unavailable. Please retry.';
      status.classList.add('error');
      load.disabled = false;
    }
  }
  load.addEventListener('click', () => { if (!load.disabled) void play(playable()); });
  return true;
}

// One AndFS attachment renderer for website messages and public widgets.
// Images and local copies are shown only after all their blocks pass verification.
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
