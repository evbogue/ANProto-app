import { createAndFS, MAX_CHUNKS, MAX_MANIFEST, SIZE } from '../vendor/andfs/andfs.js';
import { memoryStore } from '../vendor/andfs/stores.js';

export const DEFAULT_MEDIA_MIME = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "audio/mpeg",
  "audio/mp4",
  "audio/ogg",
  "audio/webm",
  "audio/wav",
  "audio/x-wav",
  "video/mp4",
  "video/ogg",
  "video/webm",
  "video/quicktime",
]);
export const OPAQUE_MEDIA_MIME = "application/octet-stream";
export const MAX_MEDIA_BYTES = SIZE * MAX_CHUNKS;
// Small files travel in one request. Larger ones upload chunk by chunk.
const wholeUploadBytes = 2 * 1024 * 1024;

// Browsers play QuickTime files with their MP4 support when labelled as MP4.
export const playableBlob = (file) =>
  file.type === "video/quicktime" ? file.slice(0, file.size, "video/mp4") : file;

// Hash a file into its AndFS manifest without keeping a second copy of it.
export function describeAndFSFile(file) {
  return createAndFS({ store: { get: async () => undefined, put: async () => {} } }).add(file);
}

const pause = (ms, signal) => new Promise((resolve, reject) => {
  const abort = () => { clearTimeout(timer); reject(signal.reason); };
  const timer = setTimeout(() => { signal?.removeEventListener("abort", abort); resolve(); }, ms);
  signal?.addEventListener("abort", abort, { once: true });
});

async function uploadError(response) {
  const detail = await response.text();
  let message = detail;
  try { message = JSON.parse(detail).error || detail; } catch {}
  return new Error(message || `Upload failed (${response.status})`);
}

export function isAndFSPlayableMedia(meta) {
  return (meta?.type === 'audio' || meta?.type === 'video') && typeof meta.andfs === 'string' && /^[A-Za-z0-9_-]{43}$/.test(meta.andfs)
    && typeof meta.mime === 'string' && meta.mime.startsWith(meta.type + '/') && DEFAULT_MEDIA_MIME.has(meta.mime);
}

// Follow the selected branch through text edits and permission changes.
// Only inherit player fields, never the editing writer's profile or permissions.
export function revisionMedia(post, versions = []) {
  let row = versions[0]
  if (!row || post.parsed.type === 'quote') return post.parsed
  const byId = new Map(versions.map(version => [version.id, version]))
  while (row && byId.delete(row.id)) {
    if (isAndFSPlayableMedia(row.parsed)) {
      const { type, andfs, mime, media_name, media_size, media_url, media_source, media_inline, poster } = row.parsed
      return { ...post.parsed, type, andfs, mime, media_name, media_size, media_url, media_source, media_inline, poster }
    }
    row = byId.get(row.parsed.editBase)
  }
  return post.parsed
}

// Creates the exact signed upload metadata shared with evbogue.com's Timeline.
export function createAndFSMediaClient(
  {
    files,
    signPayload,
    fetchImpl = fetch,
    endpoint = "/api/media",
    allowedMime = DEFAULT_MEDIA_MIME,
    maxBytes = MAX_MEDIA_BYTES,
    retryMs = 1000,
  },
) {
  if (!files?.add || !signPayload) {
    throw new Error("AndFS files and signing adapter are required");
  }
  const confirm = (saved, meta) => {
    if (saved?.andfs !== meta.andfs || saved.mime !== meta.mime || saved.media_size !== meta.media_size) {
      throw new Error("Upload server did not confirm the expected AndFS attachment");
    }
  };
  // Send the signed manifest, then only the chunks the server still needs.
  // The final signed request commits the file once every chunk has arrived.
  async function uploadChunks(meta, { manifest, readChunk, signal, onProgress } = {}) {
    const authorization = JSON.stringify({
      action: "andfs-chunks-v1", andfs: meta.andfs, mime: meta.mime, media_size: meta.media_size,
    });
    manifest ||= await files.getBlock(meta.andfs, { maxBytes: MAX_MANIFEST });
    const { chunks } = JSON.parse(new TextDecoder().decode(manifest));
    const positions = new Map(chunks.map((id, index) => [id, index]));
    readChunk ||= (id) => files.getBlock(id);
    // Lost connections and busy servers are retried; refusals are final.
    const send = async (url, init) => {
      for (let attempt = 0; ; attempt++) {
        signal?.throwIfAborted();
        let failure;
        try {
          const timeout = AbortSignal.timeout(120000);
          const response = await fetchImpl(url, { ...await init(), signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
          if (response.ok || response.status === 409) return response;
          failure = await uploadError(response);
          if (response.status < 500 || response.status === 507) failure.final = true;
        } catch (error) { failure = error; }
        signal?.throwIfAborted();
        if (failure.final || attempt >= 5) throw failure;
        await pause(retryMs * 2 ** attempt, signal);
      }
    };
    let best = Infinity;
    for (let stalled = 0; stalled < 3;) {
      const response = await send(endpoint + "/chunks", async () => ({
        method: "POST", body: manifest,
        headers: { "X-ANProto-Content": authorization, "X-ANProto-Signature": await signPayload(authorization) },
      }));
      const saved = await response.json();
      confirm(saved, meta);
      if (!Array.isArray(saved.missing)) throw new Error("Upload server did not confirm the expected AndFS attachment");
      const missing = saved.missing.filter((id) => positions.has(id));
      let done = positions.size - missing.length;
      onProgress?.(done / positions.size);
      if (!missing.length) return;
      stalled = missing.length < best ? 0 : stalled + 1;
      best = Math.min(best, missing.length);
      let restart = false, failure;
      await Promise.all(Array.from({ length: 4 }, async () => {
        while (missing.length && !restart && !failure) {
          const id = missing.shift();
          try {
            const bytes = await readChunk(id, positions.get(id));
            const reply = await send(`${endpoint}/${meta.andfs}/${id}`, async () => ({ method: "PUT", body: bytes }));
            if (reply.status === 409) restart = true;
            else onProgress?.(++done / positions.size);
          } catch (error) { failure ||= error; }
        }
      }));
      // Every request has settled, so a retry starts from a known state.
      if (failure) throw failure;
    }
    throw new Error("Upload is not making progress. Please retry.");
  }
  return {
    // Resume an upload whose bytes were staged earlier. A staged File is read
    // from disk one chunk at a time.
    async uploadStaged(meta, { file, manifest, signal, onProgress } = {}) {
      await uploadChunks(meta, { manifest, signal, onProgress,
        ...(file ? { readChunk: (_id, index) => file.slice(index * SIZE, (index + 1) * SIZE).arrayBuffer() } : {}) });
    },
    async upload(input, { reply, replyto, onStatus } = {}) {
      if (Boolean(reply) !== Boolean(replyto)) throw new Error("A media reply requires both reply and replyto");
      const mime = (input.type || "").split(";")[0].toLowerCase();
      if (!allowedMime.has(mime)) {
        throw new Error("Unsupported image, audio, or video format");
      }
      if (!input.size || input.size > maxBytes) {
        throw new Error(
          `Media must be between 1 byte and ${maxBytes / 1024 / 1024} MiB`,
        );
      }
      onStatus?.("Preparing verified AndFS attachment…");
      const added = await files.add(input);
      const authorization = JSON.stringify({
        action: "andfs-upload-v1",
        andfs: added.manifestHash,
        mime,
        media_size: input.size,
        ...(reply ? { reply } : {}),
        ...(replyto ? { replyto } : {}),
      });
      onStatus?.("Uploading verified AndFS attachment…");
      const uploaded = { andfs: added.manifestHash, mime, media_size: input.size };
      if (input.size > wholeUploadBytes) {
        await uploadChunks(uploaded, { manifest: added.manifest,
          readChunk: (_id, index) => input.slice(index * SIZE, (index + 1) * SIZE).arrayBuffer() });
      } else {
      const response = await fetchImpl(endpoint, {
        method: "POST",
        body: input,
        headers: {
          "X-ANProto-Content": authorization,
          "X-ANProto-Signature": await signPayload(authorization),
        },
      });
      if (!response.ok) throw await uploadError(response);
      confirm(await response.json(), uploaded);
      }
      onStatus?.("Ready to publish");
      const media_url = "/#" + added.manifestHash;
      return {
        type: mime.split("/")[0],
        andfs: added.manifestHash,
        mime,
        media_name: input.name || `${mime.split("/")[0]}-${Date.now()}`,
        media_size: input.size,
        media_url,
      };
    },
  };
}

// New signed references identify bytes only. The consuming adapter selects storage.
// Historical absolute references retain their original source for compatibility.
const moduleURL = new URL(import.meta.url);
const defaultMediaURL = /^https?:$/.test(moduleURL.protocol) ? moduleURL.origin : undefined;
const portableReference = value => /^\/?#[A-Za-z0-9_-]{43}$/.test(value || "");
export function andfsSource(meta, baseURL = defaultMediaURL) {
  const reference = meta.media_source || (portableReference(meta.media_url) || !meta.media_url ? baseURL : meta.media_url);
  if (!reference) throw new Error('AndFS media has no source');
  const url = new URL(reference, baseURL);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Unsupported AndFS media source URL');
  }
  if (!meta.media_source) url.pathname = url.pathname.replace(/\/media\/[^/]+\/?$/, '') || '/';
  url.search = ''; url.hash = '';
  return url.href.replace(/\/$/, '');
}

async function readChunks(files, manifest, signal, receive) {
  const controller = new AbortController();
  const scoped = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const concurrency = 4;
  try {
    for (let start = 0; start < manifest.chunks.length; start += concurrency) {
      await Promise.all(manifest.chunks.slice(start, start + concurrency).map(async (id, index) => {
        const offset = (start + index) * SIZE;
        const chunk = await files.getBlock(id, { signal: scoped });
        if (chunk.length !== Math.min(SIZE, manifest.size - offset)) throw new Error('Chunk length mismatch');
        receive(chunk, start + index);
      }));
    }
    scoped.throwIfAborted();
  } finally {
    controller.abort();
  }
}

function sourceFiles(source, { store, fetchImpl }) {
  return createAndFS({ store, sources: [{
    async get(id, { signal, maxBytes }) {
      const response = await fetchImpl(`${source}/blobs/${id}`, { signal });
      if (!response.ok) throw new Error(`AndFS source returned HTTP ${response.status}`);
      // Bound untrusted network responses before passing them to the verifier.
      const reader = response.body.getReader();
      const parts = []; let length = 0;
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          length += value.length;
          if (length > maxBytes) throw new Error('AndFS block exceeds size limit');
          parts.push(value);
        }
      } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
      const bytes = new Uint8Array(length); let offset = 0;
      for (const part of parts) { bytes.set(part, offset); offset += part.length; }
      return bytes;
    }
  }] });
}

async function readManifest(files, meta, signal, maxBytes) {
  const manifest = await files.manifest(meta.andfs, { signal });
  if (manifest.size > maxBytes) throw new Error('AndFS media exceeds playback size limit');
  if (meta.media_size !== undefined && manifest.size !== meta.media_size) {
    throw new Error('AndFS size does not match signed metadata');
  }
  return manifest;
}

// Sync a file into a media library block by block. Blocks already held are not
// fetched again, so an interrupted sync resumes. Returns false if it cannot fit.
export async function syncAndFSMedia(meta, { library, fetchImpl = fetch, signal, baseURL, onProgress } = {}) {
  if (await library.has(meta.andfs)) return true;
  if (!await library.begin(meta.andfs, meta.media_size)) return false;
  const files = sourceFiles(andfsSource(meta, baseURL), { store: library, fetchImpl });
  const manifest = await readManifest(files, meta, signal, MAX_MEDIA_BYTES);
  let done = 0;
  await readChunks(files, manifest, signal, () => onProgress?.(++done / manifest.chunks.length));
  await library.finish(meta.andfs, manifest.size);
  return true;
}

// Read and verify a whole attachment as a Blob, which browsers can keep on disk.
export async function readAndFSBlob(meta, { store = memoryStore(), fetchImpl = fetch, signal, baseURL, onProgress } = {}) {
  const files = sourceFiles(andfsSource(meta, baseURL), { store, fetchImpl });
  const manifest = await readManifest(files, meta, signal, MAX_MEDIA_BYTES);
  const parts = new Array(manifest.chunks.length);
  let done = 0;
  await readChunks(files, manifest, signal, (chunk, index) => {
    parts[index] = new Blob([chunk]);
    onProgress?.(++done / parts.length);
  });
  return new Blob(parts, { type: meta.mime || '' });
}

export async function readAndFSMedia(meta, { store = memoryStore(), fetchImpl = fetch, fetchFile, signal, baseURL, maxBytes = 32 * 1024 * 1024 } = {}) {
  const source = andfsSource(meta, baseURL);
  const files = sourceFiles(source, { store, fetchImpl });
  try {
    const manifest = await readManifest(files, meta, signal, maxBytes);
    const bytes = new Uint8Array(manifest.size);
    await readChunks(files, manifest, signal, (chunk, index) => bytes.set(chunk, index * SIZE));
    return bytes;
  } catch (error) {
    signal?.throwIfAborted();
    if (meta.type !== 'image' || !fetchFile) throw error;
    const bytes = await fetchFile(meta.andfs, { source, signal, maxBytes });
    if (!(bytes instanceof Uint8Array) || bytes.length > maxBytes ||
        (meta.media_size !== undefined && bytes.length !== meta.media_size)) throw error;
    // Stage untrusted bytes separately: never cache a gateway's response until
    // rebuilding the complete manifest proves it matches the signed hash.
    const staging = createAndFS({ store: memoryStore() });
    const added = await staging.add(bytes, { signal });
    if (added.manifestHash !== meta.andfs) throw new Error('Image does not match its AndFS hash');
    await files.add(bytes, { signal });
    return bytes;
  }
}

// Inline image URLs are inside the signed Markdown body. The fragment (or
// historical gateway path) binds the manifest and identifies its source.
export function andfsImageMetadata(reference, baseURL = defaultMediaURL) {
  try {
    if (portableReference(reference)) return { type: 'image', andfs: reference.split('#')[1], media_url: reference };
    const url = new URL(reference, baseURL);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    if (/^#[A-Za-z0-9_-]{43}$/.test(url.hash)) {
      const source = new URL(url.href); source.hash = ''; source.search = '';
      return { type: 'image', andfs: url.hash.slice(1), media_url: url.href, media_source: source.href.replace(/\/$/, '') };
    }
    const match = /^(.*)\/media\/([A-Za-z0-9_-]{43})$/.exec(url.pathname);
    if (!match) return null;
    return { type: 'image', andfs: match[2], media_url: url.href, media_source: url.origin + match[1] };
  } catch { return null; }
}

// The composer writes one standalone Markdown link for the positioned player.
export function isInlinePlayableBlock(block, meta) {
  return meta?.media_inline === 'playable' && block.tag === 'p' && block.units?.length > 0 &&
    block.units.every(unit => !unit.code && !unit.literal &&
      unit.parents?.some(parent => parent.tag === 'a' && parent.href === meta.media_url));
}

// Hide only the exact trailing compatibility link generated by the composer.
// Signed bytes and deliberate links embedded in prose remain unchanged.
export function attachmentDisplayBody(meta) {
  const body = typeof meta.body === 'string' ? meta.body : '';
  if (!meta.andfs || !['audio', 'video'].includes(meta.type) || typeof meta.media_url !== 'string' || !meta.media_url) return body;
  const trimmed = body.trimEnd();
  if (trimmed === meta.media_url) return '';
  const suffix = '\n\n' + meta.media_url;
  return trimmed.endsWith(suffix) ? trimmed.slice(0, -suffix.length) : body;
}
