import { showScopedDialog } from './dialog-scope.js';
import { createProfileLinksEditor } from './profile-links.js';
import { createPhotoCropper } from './photo-cropper.js';
import { readImageFile } from './image-source.js';
import { andfsImageMetadata } from '../andfs.js';

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
};

// UI only: the consuming frame owns identity, storage and publication.
export function createProfileEditor({ name = '', bio = '', links = [], imageSrc = '', imageRef = '', photoState = null, draftPhoto, onImageChange, onLinkRowsChange, onBusy, mediaOptions, helpOnDemand = false, inline = false, backgroundSrc = '', backgroundRef = '', hasBackground = false, backgroundState, draftBackground, onBackgroundChange }) {
  const fields = el('div', 'profile-fields profile-edit-only');
  const field = (title, control) => {
    const label = el('label', 'profile-field');
    label.append(el('span', '', title), control);
    fields.append(label);
    return control;
  };
  const nameInput = field('Display name', el('input'));
  nameInput.value = name;
  nameInput.required = true;
  nameInput.maxLength = 100;
  nameInput.autocomplete = 'nickname';
  const bioInput = field('Bio (optional)', el('textarea'));
  bioInput.rows = 4;
  bioInput.placeholder = 'Tell people a little about yourself';
  bioInput.value = bio;
  const linksEditor = createProfileLinksEditor({ showHint: !helpOnDemand, compact: helpOnDemand, onRowsChange: onLinkRowsChange });
  linksEditor.setLinks(links);
  fields.append(linksEditor.element);
  const avatar = createPhotoEditor({ imageSrc, imageRef, photoState, draftPhoto, onImageChange, onBusy, mediaOptions, helpOnDemand, iconControls: inline });
  const cover = inline ? createPhotoEditor({ imageSrc: backgroundSrc, imageRef: backgroundRef, photoState: backgroundState, hasImage: hasBackground, draftPhoto: draftBackground, onImageChange: onBackgroundChange, onBusy, mediaOptions, helpOnDemand, cover: true, iconControls: true }) : null;
  return {
    fields, photo: avatar.photo, image: avatar.image, placeholder: avatar.placeholder, nameInput, bioInput, linksEditor, cover,
    choosePhoto() { avatar.choosePhoto(); },
    reset({ name, bio, links, imageSrc, photoState = null }) {
      nameInput.value = name; bioInput.value = bio; linksEditor.setLinks(links); avatar.reset({ imageSrc, photoState });
    },
    set disabled(value) {
      nameInput.disabled = bioInput.disabled = value;
      avatar.disabled = value; if (cover) cover.disabled = value;
      linksEditor.disabled = value;
    }
  };
}

function createPhotoEditor({ imageSrc = '', imageRef = '', hasImage = false, photoState, draftPhoto, onImageChange, onBusy, mediaOptions, helpOnDemand, cover = false, iconControls = false }) {
  if (draftPhoto?.removed) imageRef = '';
  const photo = el('div', 'profile-photo-editor profile-edit-only' + (cover ? ' profile-cover-editor profile-cover-frame' : ''));
  const image = el('img', cover ? 'profile-cover-image' : 'profile-avatar');
  if (!draftPhoto?.removed && (draftPhoto?.data || imageSrc)) image.src = draftPhoto?.data || imageSrc;
  image.alt = cover ? 'Profile background preview' : 'Profile photo preview';
  const placeholder = el('span', 'profile-avatar-placeholder', ''); placeholder.setAttribute('aria-hidden', 'true');
  const iconButton = (label, paths) => {
    const control = el('button', iconControls ? 'profile-image-action' : '', label);
    if (iconControls) {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      for (const [key, value] of Object.entries({ viewBox: '0 0 24 24', width: '18', height: '18', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(key, value);
      for (const d of paths) { const path = document.createElementNS(svg.namespaceURI, 'path'); path.setAttribute('d', d); svg.append(path); }
      control.replaceChildren(svg); control.setAttribute('aria-label', label); control.title = label;
    }
    control.type = 'button';
    return control;
  };
  const choose = iconButton(cover ? 'Change cover' : 'Change photo', ['M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3Z','M15 13a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z']);
  choose.type = 'button';
  const upload = el('input');
  upload.type = 'file';
  upload.accept = 'image/png,image/jpeg,image/gif,image/webp';
  upload.hidden = true;
  const photoStatus = el('p', 'profile-help');
  photoStatus.setAttribute('role', 'status');
  photo.append(image, choose, upload, photoStatus);
  if (!cover) photo.insertBefore(placeholder, image);
  const adjust = iconButton(cover ? 'Reposition cover' : 'Adjust crop', ['M6 2v14a2 2 0 0 0 2 2h14','M2 6h14a2 2 0 0 1 2 2v14']); adjust.type = 'button';
  adjust.title = cover ? 'Position and scale cover' : 'Position and scale profile photo';
  photo.insertBefore(adjust, upload);
  let originalFile = draftPhoto?.original || null, state = draftPhoto?.removed ? null : draftPhoto || photoState;
  const remove = iconButton('Remove cover', ['m6 6 12 12','M18 6 6 18']); remove.type = 'button';
  if (cover) { photo.insertBefore(remove, upload); remove.onclick = () => { originalFile = state = null; imageSrc = imageRef = ''; hasImage = false; image.removeAttribute('src'); updateAdjust(); onImageChange(null, null, { removed: true }); delete photoStatus.dataset.error; photoStatus.textContent = 'Cover removed. Save changes to publish.'; }; }
  const updateAdjust = () => { adjust.hidden = !originalFile && !state?.original && !andfsImageMetadata(imageRef, mediaOptions?.baseURL); remove.hidden = !(state || image.getAttribute('src') || ((imageSrc || hasImage) && !draftPhoto?.removed)); };
  updateAdjust();
  choose.onclick = () => upload.click();
  const openCrop = async (file, settings = null) => {
    if (!file || file.size > 32 * 1024 * 1024) { photoStatus.dataset.error = 'true'; photoStatus.textContent = 'Choose an image up to 32 MiB.'; return; }
    const url = URL.createObjectURL(file), source = new Image();
    let controller, dialog, closed = false;
    try {
      source.src = url; await source.decode();
      dialog = el('dialog', 'identity-dialog photo-crop-dialog');
      const heading = el('h2', '', cover ? 'Frame your cover' : 'Frame your photo');
      if (cover) dialog.classList.add('cover-crop-dialog');
      heading.id = 'photo-crop-' + crypto.randomUUID(); dialog.setAttribute('aria-labelledby', heading.id);
      const stage = el('div', 'photo-crop-stage'); stage.tabIndex = 0;
      stage.setAttribute('role', 'group');
      stage.setAttribute('aria-label', 'Photo framing. Drag to move; use arrow keys to adjust.');
      const preview = el('canvas', 'photo-crop-preview'); preview.width = cover ? 384 : 192; preview.height = cover ? 128 : 192;
      preview.setAttribute('aria-label', cover ? 'Profile cover preview' : 'Circular profile photo preview');
      const size = el('p', 'profile-help'); size.setAttribute('role', 'status');
      const zoom = el('input'); Object.assign(zoom, { type: 'range', min: 1, max: 6, step: .01, value: 1 });
      const angle = el('input'); Object.assign(angle, { type: 'range', min: -180, max: 180, step: .1, value: 0 });
      const controls = el('div', 'photo-crop-controls');
      const zoomValue = el('output', 'photo-crop-value');
      const angleValue = el('output', 'photo-crop-value');
      const zoomLabel = el('label', 'profile-field photo-crop-zoom');
      const zoomHeading = el('span', 'photo-crop-label', 'Zoom'); zoomHeading.append(zoomValue);
      zoom.setAttribute('aria-label', 'Zoom');
      zoomLabel.append(zoomHeading, zoom);
      const changeZoom = (title, delta) => {
        const button = el('button', 'photo-crop-step', delta < 0 ? '−' : '+');
        button.type = 'button'; button.setAttribute('aria-label', title);
        button.disabled = true;
        button.onclick = () => controller?.setZoom(Math.max(1, Math.min(Number(zoom.max), Number(zoom.value) + delta)));
        return button;
      };
      const zoomOut = changeZoom('Zoom out', -.1), zoomIn = changeZoom('Zoom in', .1);
      const zoomRow = el('div', 'photo-crop-zoom-row'); zoomRow.append(zoomOut, zoomLabel, zoomIn);
      const angleLabel = el('label', 'profile-field photo-crop-angle');
      const angleHeading = el('span', 'photo-crop-label', 'Angle'); angleHeading.append(angleValue);
      angle.setAttribute('aria-label', 'Angle'); angleLabel.append(angleHeading, angle);
      controls.append(zoomRow, angleLabel);
      const turns = el('div', 'profile-actions');
      for (const [title, run] of [['Rotate left 90°', () => controller.rotate(-90)], ['Rotate right 90°', () => controller.rotate(90)], ['Reset crop', () => controller.reset()]]) {
        const button = el('button', '', title); button.type = 'button'; button.onclick = run; turns.append(button);
      }
      const actions = el('div', 'profile-actions photo-crop-confirm');
      const apply = el('button', 'primary-action', cover ? 'Use cover' : 'Use photo'), cancel = el('button', '', 'Cancel crop');
      apply.type = cancel.type = 'button'; apply.disabled = true; actions.append(apply, cancel);
      const cropStatus = el('p', 'profile-help'); cropStatus.setAttribute('role', 'status');
      const instructions = el('p', 'profile-help', 'Use arrow keys to position, and adjust the angle to straighten the image.');
      if (helpOnDemand) {
        const header = el('div', 'photo-crop-header');
        const help = el('details', 'photo-crop-help');
        const trigger = el('summary', '', '?');
        trigger.setAttribute('aria-label', 'About framing your photo');
        help.append(trigger, instructions);
        header.append(heading, help);
        dialog.append(header);
      } else {
        dialog.append(heading, instructions);
      }
      const positionHint = el('p', 'photo-crop-position-hint', 'Drag to position · pinch to zoom');
      positionHint.id = heading.id + '-hint'; stage.setAttribute('aria-describedby', positionHint.id);
      dialog.append(stage, positionHint, controls, preview, turns, size, actions, cropStatus);
      let applying = false;
      dialog.addEventListener('cancel', event => { if (applying) event.preventDefault(); });
      dialog.addEventListener('close', () => { closed = true; controller?.destroy(); URL.revokeObjectURL(url); dialog.remove(); }, { once: true });
      cancel.onclick = () => dialog.close();
      showScopedDialog(dialog, photo);
      controller = await createPhotoCropper(stage, preview, source, settings, value => {
        zoom.max = Math.max(6, Math.ceil(value.zoom)); zoom.value = value.zoom;
        zoomValue.textContent = Math.round(value.zoom * 100) + '%'; zoom.setAttribute('aria-valuetext', zoomValue.textContent);
        zoomOut.disabled = value.zoom <= 1.001; zoomIn.disabled = value.zoom >= Number(zoom.max) - .001;
        angle.value = value.angle; angleValue.textContent = `${value.angle.toFixed(1)}°`;
        angle.setAttribute('aria-valuetext', `${value.angle.toFixed(1)} degrees`);
        size.textContent = `Saved photo: ${value.size} × ${cover ? Math.round(value.size / 3) : value.size} pixels. Original kept at ${source.naturalWidth} × ${source.naturalHeight}.`;
      }, cover ? { aspectRatio: 3, maxWidth: 1280 } : undefined);
      if (closed) { controller.destroy(); return; }
      zoom.oninput = () => controller.setZoom(Number(zoom.value));
      angle.oninput = () => controller.setAngle(Number(angle.value));
      stage.onkeydown = event => {
        const moves = { ArrowLeft: [-8,0], ArrowRight: [8,0], ArrowUp: [0,-8], ArrowDown: [0,8] };
        if (moves[event.key]) { event.preventDefault(); controller.move(...moves[event.key]); }
      };
      apply.disabled = false;
      apply.onclick = async () => {
        if (applying) return;
        applying = true; onBusy?.(true); apply.disabled = cancel.disabled = true; controls.inert = turns.inert = stage.inert = true;
        try {
          const result = await controller.export(); cropStatus.textContent = 'Uploading photo…';
          const saved = await onImageChange(result.data, result.file, { original: file, crop: result.crop, onStatus: text => { cropStatus.textContent = text; } });
          state = saved || { crop: result.crop }; originalFile = file; image.src = result.data; updateAdjust(); delete photoStatus.dataset.error; photoStatus.textContent = cover ? 'Cover ready. Save changes to publish it.' : 'Photo ready. Save changes to publish it.'; dialog.close();
        } catch (error) {
          cropStatus.textContent = error.message || 'Could not upload this photo. Try again.';
        } finally {
          applying = false; onBusy?.(false); apply.disabled = cancel.disabled = false; controls.inert = turns.inert = stage.inert = false;
        }
      };
    } catch {
      controller?.destroy(); dialog?.close(); URL.revokeObjectURL(url);
      if (!closed) { photoStatus.dataset.error = 'true'; photoStatus.textContent = 'Could not open this image. Try a different file.'; }
    }
  };
  upload.onchange = () => { const file = upload.files?.[0]; upload.value = ''; if (file) void openCrop(file); };
  adjust.onclick = async () => {
    adjust.disabled = true;
    try { await openCrop(originalFile || await readImageFile(state?.original || imageRef, mediaOptions), (state?.original || originalFile) ? state?.crop : null); }
    catch { photoStatus.dataset.error = 'true'; photoStatus.textContent = 'Could not retrieve the original photo. Try again.'; }
    finally { adjust.disabled = false; }
  };
  return { photo, image, placeholder, choosePhoto() { if (!choose.disabled) upload.click(); },
    set disabled(value) { choose.disabled = adjust.disabled = remove.disabled = value; },
    reset({ imageSrc: next = '', photoState = null }) { imageSrc = next; image.src = next; state = photoState; originalFile = null; updateAdjust(); photoStatus.textContent = ''; }
  };
}
