const pause = ms => new Promise(resolve => setTimeout(resolve, ms))

function once(target, event, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    target.addEventListener(event, resolve, { once: true, signal })
    target.addEventListener('error', () => reject(Error('This browser cannot read the video')), { once: true, signal })
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  })
}

// A canvas drawn before the browser has painted a frame is one flat color.
export function isBlankImage(source, width, height, doc = document) {
  const canvas = doc.createElement('canvas')
  canvas.width = 32
  canvas.height = 32
  const context = canvas.getContext('2d', { willReadFrequently: true })
  context.drawImage(source, 0, 0, width, height, 0, 0, 32, 32)
  const { data } = context.getImageData(0, 0, 32, 32)
  let low = 255, high = 0
  for (let index = 0; index < data.length; index += 4) {
    const light = (data[index] + data[index + 1] + data[index + 2]) / 3
    low = Math.min(low, light)
    high = Math.max(high, light)
  }
  return high - low < 12
}

// Draw one early frame of a video as a JPEG. A seek can finish before its frame
// is available to a canvas, so check each drawing and wait or move on if blank.
// Returns null when this browser cannot show the video.
export async function captureVideoFrame(src, { maxEdge = 960, timeoutMs = 20000, signal: stop, doc = document } = {}) {
  const finished = new AbortController()
  const signal = AbortSignal.any([finished.signal, AbortSignal.timeout(timeoutMs), ...(stop ? [stop] : [])])
  const video = doc.createElement('video')
  try {
    video.muted = true
    video.playsInline = true
    video.preload = 'auto'
    // Some mobile browsers only decode frames for videos in the page.
    video.setAttribute('aria-hidden', 'true')
    video.tabIndex = -1
    video.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;opacity:.01;pointer-events:none'
    doc.body.append(video)
    const loaded = once(video, 'loadeddata', signal)
    video.src = src
    video.load()
    // iOS holds back frame data until playback starts. Muted playback is allowed.
    void video.play()?.catch(() => {})
    await loaded
    video.pause()
    const { videoWidth: width, videoHeight: height, duration } = video
    if (!width || !height) return null
    const scale = Math.min(1, maxEdge / Math.max(width, height))
    const canvas = doc.createElement('canvas')
    canvas.width = Math.max(1, Math.round(width * scale))
    canvas.height = Math.max(1, Math.round(height * scale))
    const times = Number.isFinite(duration) ? [Math.min(1, duration / 10), Math.min(4, duration / 3), Math.min(12, duration / 2)] : [null]
    for (const time of times) {
      if (time !== null) {
        const seeked = once(video, 'seeked', signal)
        video.currentTime = time
        await seeked
      }
      for (const wait of [0, 100, 400]) {
        if (wait) {
          // Playing for a moment makes the browser present a frame.
          if (wait === 400) await Promise.race([video.play()?.catch(() => {}), pause(wait)])
          await pause(wait)
          video.pause()
        }
        signal.throwIfAborted()
        canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height)
        if (!isBlankImage(canvas, canvas.width, canvas.height, doc)) {
          return await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.8))
        }
      }
    }
    return null
  } catch {
    return null
  } finally {
    finished.abort()
    video.remove()
    video.removeAttribute('src')
    video.load()
  }
}

// Measure the black margin on each edge as a fraction of the frame. Returns
// null for a blank frame, which says nothing about its margins.
function measureMargins(source, width, height, doc = document) {
  if (!width || !height || isBlankImage(source, width, height, doc)) return null
  const scale = Math.min(1, 320 / Math.max(width, height))
  const columns = Math.max(1, Math.round(width * scale)), rows = Math.max(1, Math.round(height * scale))
  const canvas = doc.createElement('canvas')
  canvas.width = columns
  canvas.height = rows
  const context = canvas.getContext('2d', { willReadFrequently: true })
  context.drawImage(source, 0, 0, columns, rows)
  const { data } = context.getImageData(0, 0, columns, rows)
  const lit = (x, y) => { const at = (y * columns + x) * 4; return Math.max(data[at], data[at + 1], data[at + 2]) > 24 }
  let top = rows, bottom = -1, left = columns, right = -1
  for (let y = 0; y < rows; y++) for (let x = 0; x < columns; x++) if (lit(x, y)) {
    top = Math.min(top, y); bottom = Math.max(bottom, y)
    left = Math.min(left, x); right = Math.max(right, x)
  }
  if (bottom < 0) return null
  return { left: left / columns, right: (columns - 1 - right) / columns, top: top / rows, bottom: (rows - 1 - bottom) / rows }
}

// Editors often place a square or wide picture inside a vertical file. Bars
// are margins that match on opposite edges.
function matchingBars({ left, right, top, bottom }) {
  const bar = (before, after) => {
    const inset = Math.max(before, after)
    return Math.abs(before - after) <= 0.02 && inset >= 0.04 && inset <= 0.4 ? inset : 0
  }
  return { x: bar(left, right), y: bar(top, bottom) }
}

export function measureBars(source, width, height, doc = document) {
  const margins = measureMargins(source, width, height, doc)
  return margins && matchingBars(margins)
}

// Redraw a still without its bars. Returns null when there is nothing to trim.
export async function trimBars(image, bars, doc = document) {
  if (!bars?.x && !bars?.y) return null
  const { naturalWidth: width, naturalHeight: height } = image
  const canvas = doc.createElement('canvas')
  canvas.width = Math.round(width * (1 - 2 * bars.x))
  canvas.height = Math.round(height * (1 - 2 * bars.y))
  canvas.getContext('2d').drawImage(image, width * bars.x, height * bars.y, canvas.width, canvas.height, 0, 0, canvas.width, canvas.height)
  return new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.85))
}

// Shape a player to its picture. The file is untouched, fullscreen shows all of
// it, and the crop is removed if a later frame uses the area behind the bars.
// A cropped still is already the visible picture. Its ratio is useful even
// when a browser cannot copy decoded video pixels into a canvas (e.g. Android).
export function fitPlayer(player, bars = null, dimensions = null, posterRatio = null) {
  let current = null, checked = 0, stopped = false, picture = null
  const size = () => ({ width: player.videoWidth, height: player.videoHeight })
  const shape = ratio => {
    if (!Number.isFinite(ratio) || ratio <= 0) return
    picture = ratio
    player.style.setProperty('--picture', String(ratio))
    player.classList.add('media-fitted')
  }
  const inferBars = () => {
    const { width, height } = size()
    if (!width || !height || !picture) return null
    const native = width / height
    const next = { x: Math.max(0, (1 - picture / native) / 2), y: Math.max(0, (1 - native / picture) / 2) }
    return next.x > 0.015 || next.y > 0.015 ? next : null
  }
  const setPosterRatio = ratio => {
    if (!Number.isFinite(ratio) || ratio <= 0) return
    shape(ratio)
    current = inferBars()
    stopped = false
  }
  const apply = (next, width, height) => {
    if (!next?.x && !next?.y) return
    current = next
    shape((width * (1 - 2 * next.x)) / (height * (1 - 2 * next.y)))
  }
  const check = () => {
    if (stopped || player.readyState < 2 || (current && Date.now() - checked < 500)) return
    checked = Date.now()
    let seen
    try { seen = measureMargins(player, player.videoWidth, player.videoHeight, player.ownerDocument) } catch { stopped = true; return }
    if (!seen) return
    if (!current) { apply(matchingBars(seen), player.videoWidth, player.videoHeight); stopped = !current; return }
    // A later frame may use the bars. Only the real decoded picture, not
    // missing or blank canvas pixels, can invalidate the initial crop. A dark
    // scene has uneven margins, but it leaves the bars black.
    if (Math.min(seen.left, seen.right) < current.x - 0.015 || Math.min(seen.top, seen.bottom) < current.y - 0.015) {
      stopped = true
      current = null
      shape(player.videoWidth / player.videoHeight)
    }
  }
  const metadata = () => {
    if (picture) current ||= inferBars()
    else if (player.videoWidth && player.videoHeight) {
      // Even an untrimmed portrait video should use its intrinsic shape.
      shape(player.videoWidth / player.videoHeight)
      // Leave current null so a later frame can still reveal baked-in bars.
    }
    check()
  }
  if (posterRatio) setPosterRatio(posterRatio)
  else if (bars && dimensions) apply(bars, dimensions.width, dimensions.height)
  if (player.readyState >= 1) metadata()
  player.addEventListener('loadedmetadata', metadata)
  for (const event of ['loadeddata', 'canplay', 'seeked', 'timeupdate']) player.addEventListener(event, check)
  for (const wait of [300, 1500]) setTimeout(() => { if (player.isConnected) check() }, wait)
  return setPosterRatio
}
