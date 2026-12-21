import { ensureSymbolFont } from './styles.js';
import { resolveImageSource, safeImageURL } from './image-source.js';
import { openImageGallery } from './image-popover.js';
import { forgetPhotoPreview, photoPreviewKey, postPhotoPreview, readPhotoPreview, rememberPhotoPreview } from './image-thumbnail.js';

// Shared image-request status copy. 'paused' means the network queue is
// suspended (no connection); the request is held, not lost.
export const imageRequestStatusText = (state) =>
  state === 'paused' ? 'Waiting for connection…'
  : state === 'queued' ? 'Waiting to request image…'
  : state === 'requested' ? 'Asking peers for image…'
  : 'Image hasn’t arrived';
export const imageRequestActive = (state) =>
  state === 'queued' || state === 'requested' || state === 'paused';
// Retry stays available while paused: the queue will not send, but the retry
// re-checks the local cache, which may have filled through another path.
export const imageRequestRetryVisible = (state) => state !== 'queued' && state !== 'requested';

// Remember the shape of verified photos so a remounted feed row can reserve
// its square frame before the browser loads the cached preview again.
const squareFrames = new Map();
const maxRememberedFrames = 192;

// Registration is explicit/lazy: importing body/gallery modules has no app effects.
class WiredoveImageGallery extends (globalThis.HTMLElement || class {}) {
  set options(value) { this._options = value; this.render(); }
  get items() { return this._options?.images || []; }
  connectedCallback() { ensureSymbolFont(this.ownerDocument); this.observe(); }
  disconnectedCallback() {
    this._subscriptions?.forEach(stop => stop());
    this._subscriptions = [];
    this._observer?.disconnect();
    this._controller?.abort();
    this._previewURLs?.forEach(url => URL.revokeObjectURL(url));
    this._previewURLs = new Set();
    if (typeof this._stopViewer === 'function') this._stopViewer();
  }
  render() {
    this.disconnectedCallback();
    this.replaceChildren();
    this.className = 'image-gallery';
    this.dataset.count = String(this.items.length);
    const cardLayout = this._options.layout === 'card';
    this.classList.toggle('image-gallery-card', cardLayout);
    this.setAttribute('role', 'group');
    this.setAttribute('aria-label', `${this.items.length} image${this.items.length === 1 ? '' : 's'}`);
    this._controller = new AbortController();
    const visible = cardLayout ? this.items.slice(0, 4) : this.items;
    visible.forEach((item, index) => {
      const remaining = index === visible.length - 1 ? this.items.length - visible.length : 0;
      const tile = this.ownerDocument.createElement('button');
      tile.type = 'button';
      tile.className = 'image-gallery-tile';
      const openLabel = `Open image ${index + 1} of ${this.items.length}: ${item.alt || 'Post image'}`;
      const viewLabel = remaining ? `${openLabel} and ${remaining} more` : openLabel;
      tile.setAttribute('aria-label', viewLabel);
      const image = this.ownerDocument.createElement('img');
      image.alt = item.alt || 'Post image';
      // The gallery observer defers assigning src; pending images are hidden.
      image.loading = 'eager';
      image.decoding = 'async';
      const status = this.ownerDocument.createElement('span');
      status.className = 'image-gallery-status';
      status.setAttribute('role', 'status');
      const symbol = this.ownerDocument.createElement('span');
      symbol.className = 'material-symbols-outlined image-gallery-symbol';
      symbol.setAttribute('aria-hidden', 'true');
      status.append(symbol);
      const fallback = this.ownerDocument.createElement('span');
      fallback.textContent = this._options.showUnavailableAlt ? item.alt : '';
      fallback.hidden = true;
      const retry = this.ownerDocument.createElement('button');
      retry.type = 'button';
      retry.className = 'image-gallery-retry';
      retry.setAttribute('aria-label', 'Retry image');
      retry.title = 'Retry image';
      const retrySymbol = this.ownerDocument.createElement('span');
      retrySymbol.className = 'material-symbols-outlined image-gallery-symbol';
      retrySymbol.setAttribute('aria-hidden', 'true'); retrySymbol.textContent = 'refresh';
      retry.append(retrySymbol);
      retry.hidden = true;
      const cell = this.ownerDocument.createElement('div');
      cell.className = 'image-gallery-cell image-pending';
      let loading = false;
      let previewURL;
      const previewKey = photoPreviewKey(item.cacheSource ?? item.src, this.ownerDocument.location?.origin, postPhotoPreview.variant);
      const singleCardPhoto = cardLayout && this.items.length === 1;
      if (singleCardPhoto && squareFrames.get(previewKey)) cell.classList.add('image-gallery-square');
      const showStatus = (label, busy = false) => {
        cell.classList.add('image-pending');
        status.hidden = false;
        fallback.hidden = busy || !fallback.textContent;
        status.setAttribute('aria-label', label);
        symbol.textContent = busy ? 'progress_activity' : 'image';
        symbol.classList.toggle('image-gallery-spinning', busy);
        tile.title = busy ? label : label + ' — Retry image';
        tile.setAttribute('aria-label', remaining ? viewLabel : tile.title);
        tile.setAttribute('aria-busy', String(busy));
      };
      showStatus('Loading image…', true);
      const failed = () => {
        tile.classList.remove('image-loaded');
        showStatus('Image unavailable');
        tile.classList.add('image-unavailable');
        retry.hidden = false;
      };
      image.addEventListener('load', () => {
        if (!this.isConnected) return;
        if (singleCardPhoto) {
          const square = image.naturalWidth > 0 && image.naturalWidth === image.naturalHeight;
          cell.classList.toggle('image-gallery-square', square);
          if (previewKey) {
            squareFrames.delete(previewKey);
            squareFrames.set(previewKey, square);
            if (squareFrames.size > maxRememberedFrames) squareFrames.delete(squareFrames.keys().next().value);
          }
        }
        status.hidden = true;
        fallback.hidden = true;
        cell.classList.remove('image-pending');
        symbol.classList.remove('image-gallery-spinning');
        tile.setAttribute('aria-label', viewLabel); tile.title = viewLabel;
        tile.removeAttribute('aria-busy');
        tile.classList.remove('image-unavailable');
        tile.classList.add('image-loaded');
        retry.hidden = true;
        if (!previewURL) void rememberPhotoPreview(previewKey, image, this._controller.signal, undefined, postPhotoPreview);
      });
      image.addEventListener('error', () => {
        if (previewURL) {
          URL.revokeObjectURL(previewURL);
          this._previewURLs.delete(previewURL);
          previewURL = undefined;
          void forgetPhotoPreview(previewKey);
          void tile._load(true);
        } else failed();
      });
      tile._load = async (retryRequest = false) => {
        if (loading || this._controller.signal.aborted || !this.isConnected) return;
        loading = true;
        if (previewURL) {
          URL.revokeObjectURL(previewURL);
          this._previewURLs.delete(previewURL);
          previewURL = undefined;
        }
        const controller = this._controller;
        retry.hidden = true;
        showStatus('Loading image…', true);
        try {
          const cached = retryRequest ? null : await readPhotoPreview(previewKey, undefined, postPhotoPreview.limit);
          if (controller.signal.aborted || !this.isConnected) return;
          if (cached) {
            previewURL = URL.createObjectURL(cached);
            this._previewURLs.add(previewURL);
            image.src = previewURL;
          } else {
            const src = await resolveImageSource(item, this._options.resolveImage,
              controller.signal, retryRequest, this._options.mediaOptions);
            if (controller.signal.aborted || !this.isConnected) return;
            if (src) image.src = src;
            else { failed(); tile._watch?.(); }
          }
        } catch { if (!controller.signal.aborted) failed(); }
        finally { loading = false; }
      };
      retry.onclick = () => tile._load(true);
      tile._watch = () => {
        tile._stop?.();
        if (!this._options.resolveImage?.subscribe) return;
        const stop = this._options.resolveImage.subscribe(item.src, ({ state }) => {
          if (!this.isConnected || tile.classList.contains('image-loaded')) return;
          if (state === 'received') { void tile._load(); return; }
          showStatus(imageRequestStatusText(state), state === 'queued' || state === 'requested');
          retry.hidden = !imageRequestRetryVisible(state);
        });
        tile._stop = stop;
        this._subscriptions.push(stop);
      };
      tile.addEventListener('click', event => {
        event.preventDefault();
        event.stopPropagation();
        if (!remaining && !tile.classList.contains('image-loaded')) { void tile._load(true); return; }
        const request = { images: this.items, index, trigger: tile, owner: this,
          resolveImage: this._options.resolveImage, mediaOptions: this._options.mediaOptions };
        this._stopViewer = (this._options.onOpen || openImageGallery)(request);
      });
      tile.append(image, status);
      if (remaining) {
        const count = this.ownerDocument.createElement('span');
        count.className = 'image-gallery-overflow';
        count.setAttribute('aria-hidden', 'true');
        count.textContent = '+' + remaining;
        tile.append(count);
      }
      if (cardLayout) {
        status.append(fallback);
        cell.append(tile, retry);
      } else cell.append(tile, fallback, retry);
      this.append(cell);
    });
    if (this.isConnected) this.observe();
  }
  observe() {
    if (!this._options) return;
    if (this._controller?.signal.aborted) {
      this._controller = new AbortController();
      for (const image of this.querySelectorAll('.image-gallery-tile img[src^="blob:"]')) image.removeAttribute('src');
    }
    this._observer?.disconnect();
    const tiles = [...this.querySelectorAll('.image-gallery-tile')];
    const IO = this.ownerDocument.defaultView.IntersectionObserver;
    if (!IO) { tiles.forEach(tile => tile._load()); return; }
    this._observer = new IO(entries => entries.forEach(entry => {
      if (entry.isIntersecting) { this._observer.unobserve(entry.target); entry.target._load(); }
    }), {
      rootMargin: this._options.mediaOptions?.rootMargin ?? '200px',
      ...this._options.mediaOptions?.imageObserverOptions,
    });
    tiles.forEach(tile => this._observer.observe(tile));
  }
  refreshSource(hash, src) {
    this.items.forEach((item, index) => {
      if (item.src !== hash) return;
      const image = this.querySelectorAll('.image-gallery-tile img')[index];
      const safe = safeImageURL(src, { resolved: true });
      if (image && safe && !image.src.startsWith('blob:')) image.src = safe;
    });
  }
}

export function createImageGallery({ images, resolveImage, onOpen, mediaOptions, showUnavailableAlt, layout, document: doc = globalThis.document }) {
  const registry = doc.defaultView.customElements;
  if (!registry.get('wiredove-image-gallery')) registry.define('wiredove-image-gallery', WiredoveImageGallery);
  const gallery = doc.createElement('wiredove-image-gallery');
  gallery.options = { images, resolveImage, onOpen, mediaOptions, showUnavailableAlt, layout };
  return gallery;
}
