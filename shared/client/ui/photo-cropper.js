// A fixed photo aperture: move the image underneath it, not a crop rectangle.
// All geometry is normalized to the aperture width so framing survives resize
// and remains compatible with the v1 transforms from the previous cropper.
export async function createPhotoCropper(stage, source, settings, onChange, { aspectRatio = 1, maxWidth = 256, inlineFrame = false } = {}) {
  await source.decode();
  if (!stage.isConnected) throw new DOMException('Crop cancelled', 'AbortError');
  const sw = source.naturalWidth, sh = source.naturalHeight, h = 1 / aspectRatio;
  if (!sw || !sh) throw Error('Image has no dimensions');
  const canvas = document.createElement('canvas');
  canvas.className = 'photo-position-canvas';
  canvas.setAttribute('aria-hidden', 'true');
  stage.replaceChildren(canvas);
  const ctx = canvas.getContext('2d');
  let scale, angle = 0, x = .5, y = h/2, disposed = false;
  let geometry = { left: 0, top: 0, width: 1, height: h };
  const minScale = () => {
    const c = Math.abs(Math.cos(angle)), s = Math.abs(Math.sin(angle));
    return Math.max((c+h*s)/sw,(s+h*c)/sh);
  };
  const base = Math.max(1/sw,h/sh);
  scale = base;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const fit = () => {
    const c = Math.cos(angle), s = Math.sin(angle);
    const spanU = Math.abs(c)+h*Math.abs(s), spanV = Math.abs(s)+h*Math.abs(c);
    scale = clamp(scale,minScale(),Math.max(minScale(),base*6));
    const marginU = Math.max(0,(sw*scale-spanU)/2), marginV = Math.max(0,(sh*scale-spanV)/2);
    const dx = x-.5, dy = y-h/2;
    const u = clamp(dx*c+dy*s,-marginU,marginU), v = clamp(-dx*s+dy*c,-marginV,marginV);
    x = .5+u*c-v*s; y = h/2+u*s+v*c;
  };
  // Preserve existing originals and rotation from signed v1 profiles.
  if (settings?.version === 1 && settings.source_width === sw && settings.source_height === sh &&
      Array.isArray(settings.matrix) && settings.matrix.length === 6 && settings.matrix.every(Number.isFinite)) {
    const [a,b,c,d,cx,cy] = settings.matrix;
    if (Math.hypot(a,b)>0 && Math.abs(a*d-b*c)>1e-15) {
      scale = Math.hypot(a,b); angle = Math.atan2(b,a); x = cx; y = cy;
    }
  }
  function drawImage(context, width) {
    context.save();
    context.translate(x*width,y*width);
    context.rotate(angle);
    context.scale(scale*width,scale*width);
    context.drawImage(source,-sw/2,-sh/2);
    context.restore();
  }
  const size = () => Math.max(1,Math.floor(Math.min(maxWidth,1/scale)+1e-6));
  const cropSettings = () => {
    const c=Math.cos(angle), s=Math.sin(angle);
    return {version:1,source_width:sw,source_height:sh,matrix:[c*scale,s*scale,-s*scale,c*scale,x,y],output_size:size()};
  };
  function render() {
    if (disposed) return;
    fit();
    const w = stage.clientWidth, ht = stage.clientHeight;
    if (!w || !ht) return;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const width = inlineFrame ? w : Math.min(w-24,(ht-24)*aspectRatio);
    if (width<=0) return;
    const left = (w-width)/2, top = (ht-width*h)/2;
    geometry = { left, top, width, height: width*h };
    if (canvas.width !== Math.round(w*ratio) || canvas.height !== Math.round(ht*ratio)) {
      canvas.width = Math.round(w*ratio); canvas.height = Math.round(ht*ratio);
    }
    ctx.setTransform(ratio,0,0,ratio,0,0);
    ctx.clearRect(0,0,w,ht);
    ctx.fillStyle = '#151515'; ctx.fillRect(0,0,w,ht);
    ctx.save(); ctx.translate(left,top); drawImage(ctx,width); ctx.restore();
    // The inline cover already is its final crop window.
    if (!inlineFrame) {
    // One window, with the outside dimmed rather than an additional preview.
    ctx.beginPath(); ctx.rect(0,0,w,ht);
    if (aspectRatio===1) { ctx.moveTo(w/2+width/2,ht/2); ctx.arc(w/2,ht/2,width/2,0,Math.PI*2); }
    else ctx.rect(left,top,width,width*h);
    ctx.fillStyle = 'rgba(0,0,0,.58)'; ctx.fill('evenodd');
    ctx.beginPath();
    if (aspectRatio===1) { ctx.moveTo(w/2+width/2,ht/2); ctx.arc(w/2,ht/2,width/2,0,Math.PI*2); }
    else ctx.rect(left,top,width,width*h);
    ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.lineWidth = 1.5; ctx.stroke();
    }
    onChange?.({size:size(),zoom:scale/base,crop:cropSettings()});
  }
  function zoomTo(value, anchorX=.5, anchorY=h/2) {
    const next = clamp(base*value,minScale(),Math.max(minScale(),base*6));
    const ratio = next/scale;
    x = anchorX+(x-anchorX)*ratio; y = anchorY+(y-anchorY)*ratio; scale = next;
    render();
  }
  const point = event => {
    const rect = stage.getBoundingClientRect();
    return {x:(event.clientX-rect.left-geometry.left)/geometry.width,y:(event.clientY-rect.top-geometry.top)/geometry.width};
  };
  const pointers = new Map();
  const pair = () => {
    const [a,b] = [...pointers.values()];
    return b ? {x:(a.x+b.x)/2,y:(a.y+b.y)/2,dist:Math.hypot(a.x-b.x,a.y-b.y)} : null;
  };
  const down = event => {
    if (event.pointerType==='mouse' && event.button!==0) return;
    event.preventDefault(); stage.focus({preventScroll:true});
    stage.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId,point(event)); stage.dataset.dragging = '';
  };
  const move = event => {
    const prior = pointers.get(event.pointerId);
    if (!prior) return;
    event.preventDefault();
    const previousPair = pair(), next = point(event);
    pointers.set(event.pointerId,next);
    const currentPair = pair();
    if (previousPair && currentPair && previousPair.dist>0 && pointers.size===2) {
      const requested = scale * currentPair.dist/previousPair.dist;
      const nextScale = clamp(requested,minScale(),Math.max(minScale(),base*6));
      const ratio = nextScale/scale;
      x = currentPair.x+(x-previousPair.x)*ratio;
      y = currentPair.y+(y-previousPair.y)*ratio; scale = nextScale;
    } else if (pointers.size===1) {
      x += next.x-prior.x; y += next.y-prior.y;
    }
    render();
  };
  const up = event => { pointers.delete(event.pointerId); if (!pointers.size) delete stage.dataset.dragging; };
  const wheel = event => {
    event.preventDefault();
    const p = point(event);
    zoomTo(scale/base*Math.exp(-event.deltaY*(event.deltaMode===1?.05:.002)),p.x,p.y);
  };
  const listeners = new AbortController(), opts = {signal:listeners.signal};
  stage.addEventListener('pointerdown',down,opts);
  stage.addEventListener('pointermove',move,opts);
  for (const type of ['pointerup','pointercancel','lostpointercapture']) stage.addEventListener(type,up,opts);
  stage.addEventListener('wheel',wheel,{...opts,passive:false});
  const resize = new ResizeObserver(render); resize.observe(stage);
  render();
  return {
    setZoom: zoomTo,
    move(dx,dy) { x+=dx/geometry.width; y+=dy/geometry.width; render(); },
    reset() { angle=0; scale=base; x=.5; y=h/2; render(); },
    async export() {
      fit();
      const width = size(), height = Math.max(1,Math.round(width*h));
      const output = document.createElement('canvas');
      output.width=width; output.height=height;
      const out = output.getContext('2d');
      out.imageSmoothingEnabled=true; out.imageSmoothingQuality='high';
      drawImage(out,width);
      let blob = await new Promise(resolve => output.toBlob(resolve,'image/webp',.85));
      if (blob?.type!=='image/webp') blob=await new Promise(resolve=>output.toBlob(resolve,'image/png'));
      if (!blob) throw Error('Could not create the cropped photo');
      const ext=blob.type==='image/webp'?'webp':'png';
      return {file:new File([blob],(aspectRatio===1?'profile-photo.':'profile-cover.')+ext,{type:blob.type}),data:output.toDataURL(blob.type,.85),
        crop:cropSettings()};
    },
    destroy() { disposed=true; resize.disconnect(); listeners.abort(); pointers.clear(); canvas.remove(); }
  };
}
