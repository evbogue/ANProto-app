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
export function createProfileEditor({ name = '', bio = '', links = [], imageSrc = '', imageRef = '', photoState = null, draftPhoto, onImageChange, onLinkRowsChange, onBusy, mediaOptions, inline = false, authorKey = '', keyLabel = '', backgroundSrc = '', backgroundRef = '', hasBackground = false, backgroundState, draftBackground, onBackgroundChange, onBackgroundDraft }) {
  const fields = el('div', 'profile-fields profile-edit-only');
  const field = (title, control, className = '') => {
    const label = el('label', 'profile-field' + (className ? ' ' + className : ''));
    label.append(el('span', '', title), control);
    return label;
  };
  const nameInput = el('input');
  const nameLabel = field('Display name', nameInput, inline ? 'profile-inline-name' : '');
  if (!inline) fields.append(nameLabel);
  nameInput.value = name;
  nameInput.required = true;
  nameInput.maxLength = 100;
  nameInput.autocomplete = 'nickname';
  const avatar = createPhotoEditor({ imageSrc, imageRef, photoState, draftPhoto, onImageChange, onBusy, mediaOptions, iconControls: inline });
  const cover = inline ? createPhotoEditor({ imageSrc: backgroundSrc, imageRef: backgroundRef, photoState: backgroundState, hasImage: hasBackground, draftPhoto: draftBackground, onImageChange: onBackgroundChange, onImageDraft: onBackgroundDraft, onBusy, mediaOptions, cover: true, iconControls: true }) : null;
  let bioInput, linksEditor, layout;
  if (inline) {
    bioInput = el('textarea');
    const bioLabel = field('Bio (optional)', bioInput, 'profile-inline-bio');
    bioInput.rows = 4;
    bioInput.placeholder = 'Tell people a little about yourself';
    bioInput.value = bio;
    linksEditor = createProfileLinksEditor({ onRowsChange: onLinkRowsChange });
    linksEditor.setLinks(links);
    fields.append(linksEditor.element);
    const heading = el('div', 'profile-layout profile-layout--covered');
    const identity = el('div', 'profile-identity');
    const key = el('code', 'profile-inline-key', keyLabel);
    key.title = authorKey;
    identity.append(nameLabel, key);
    heading.append(avatar.photo, identity);
    layout = [cover.photo, heading, cover.controls, bioLabel, fields];
  } else layout = [avatar.photo, fields];
  return {
    layout, image: avatar.image, placeholder: avatar.placeholder, nameInput, bioInput, linksEditor, cover,
    async flushPhotoEdits() { await cover?.flush(); },
    destroy() { avatar.destroy(); cover?.destroy(); },
    set disabled(value) {
      nameInput.disabled = value;
      if (bioInput) bioInput.disabled = value;
      avatar.disabled = value; if (cover) cover.disabled = value;
      if (linksEditor) linksEditor.disabled = value;
    }
  };
}

function createPhotoEditor({ imageSrc = '', imageRef = '', hasImage = false, photoState, draftPhoto, onImageChange, onImageDraft, onBusy, mediaOptions, cover = false, iconControls = false }) {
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
  const coverControls = el('div','profile-cover-position-controls');
  coverControls.hidden = true;
  let activeCover, pendingCover, coverVersion = 0, disposed = false, disabled = false, avatarDialog;
  const setStatus = (text,error = false) => {
    if (error) photoStatus.dataset.error = 'true'; else delete photoStatus.dataset.error;
    photoStatus.textContent = text;
  };
  const updateAdjust = () => {
    adjust.hidden = !!activeCover || (!originalFile && !state?.original && !andfsImageMetadata(imageRef, mediaOptions?.baseURL));
    remove.hidden = !(activeCover || state || image.getAttribute('src') || ((imageSrc || hasImage) && !draftPhoto?.removed));
    choose.disabled = remove.disabled = disabled;
    adjust.disabled = disabled || !!pendingCover;
  };
  const stopCover = () => {
    activeCover?.controller.destroy();
    activeCover?.stage.remove();
    if (activeCover) URL.revokeObjectURL(activeCover.url);
    activeCover = null;
    coverControls.hidden = true;
    coverControls.replaceChildren();
  };
  if (cover) {
    photo.insertBefore(remove, upload);
    remove.onclick = () => {
      ++coverVersion; pendingCover = null; stopCover();
      originalFile = state = null; imageSrc = imageRef = ''; hasImage = false;
      image.removeAttribute('src'); updateAdjust();
      onImageChange(null, null, {removed:true}); setStatus('Cover removed.');
    };
  }
  updateAdjust();
  choose.onclick = () => upload.click();
  const valid = file => {
    if (!file || file.size > 32 * 1024 * 1024) { setStatus('Choose an image up to 32 MiB.',true); return false; }
    return true;
  };
  const stageFor = (label, cls = '') => {
    const stage=el('div','photo-crop-stage'+cls);
    stage.tabIndex=0; stage.setAttribute('role','group');
    stage.setAttribute('aria-label',label+'; use arrow keys to move.');
    return stage;
  };
  const sliderFor = label => {
    const zoom=el('input'); Object.assign(zoom,{type:'range',min:1,max:6,step:.01,value:1});
    zoom.setAttribute('aria-label',label);
    return zoom;
  };
  const wire = (stage,zoom,controller) => {
    zoom.oninput=()=>controller.setZoom(Number(zoom.value));
    stage.onkeydown=event=>{
      const moves={ArrowLeft:[-8,0],ArrowRight:[8,0],ArrowUp:[0,-8],ArrowDown:[0,8]};
      if(moves[event.key]) {event.preventDefault();controller.move(...moves[event.key]);}
    };
  };
  const updateZoom=(zoom,value)=>{
    zoom.max=Math.max(6,Math.ceil(value.zoom)); zoom.value=value.zoom;
    zoom.setAttribute('aria-valuetext',Math.round(value.zoom*100)+' percent');
  };
  const storeImage = async (result,file) => {
    const saved=await onImageChange(result.data,result.file,{original:file,crop:result.crop});
    state=saved || {crop:result.crop}; originalFile=file;
    image.src=result.data; updateAdjust(); setStatus('');
  };
  // The cover itself is the aperture. The selector never opens a second
  // window and the final image is encoded only when Save profile is pressed.
  const startCover = (load, settings, newlySelected = false) => {
    const version=++coverVersion;
    const task=(async()=>{
      let stage, url, controller, transferred=false;
      try {
        const file=await load();
        if (disposed || version!==coverVersion || !valid(file)) return;
        url=URL.createObjectURL(file); const source=new Image();
        source.src=url; await source.decode();
        if (disposed || version!==coverVersion) return;
        stage=stageFor('Position cover',' profile-cover-position-stage');
        const zoom=sliderFor('Cover zoom');
        let baseline, dirty=newlySelected, crop;
        photo.insertBefore(stage,choose);
        controller=await createPhotoCropper(stage,source,settings,value=>{
          updateZoom(zoom,value); crop=value.crop;
          if (!baseline) baseline=crop;
          else if (crop.matrix.some((v,i)=>Math.abs(v-baseline.matrix[i])>1e-9)) dirty=true;
          if (dirty && !disabled && activeCover?.stage===stage) onImageDraft?.(file,crop);
        },{aspectRatio:3,maxWidth:1280,inlineFrame:true});
        if (disposed || version!==coverVersion) return;
        stopCover();
        activeCover={stage,url,controller,file,get dirty(){return dirty}};
        if (dirty) onImageDraft?.(file,crop);
        const hint=el('span','profile-cover-position-hint','Drag to move');
        const label=el('label','profile-cover-zoom-label','Zoom');
        label.append(zoom); coverControls.replaceChildren(hint,label);
        coverControls.hidden=false;
        wire(stage,zoom,controller);
        stage.inert=coverControls.inert=disabled;
        transferred=true; // ownership moved to activeCover
        setStatus('');
      } catch (error) {
        if (!disposed && version===coverVersion) setStatus('Could not position this image. Try again.',true);
      } finally {
        if(!transferred){controller?.destroy();stage?.remove();if(url)URL.revokeObjectURL(url);}
      }
    })();
    pendingCover=task;
    updateAdjust();
    void task.finally(()=>{if(pendingCover===task){pendingCover=null; updateAdjust();}});
    return task;
  };
  const openAvatar = async (file, settings = null) => {
    if (!valid(file) || disposed) return;
    const url=URL.createObjectURL(file), source=new Image();
    let controller, dialog, closed=false;
    try {
      source.src=url; await source.decode();
      if(disposed) {URL.revokeObjectURL(url);return;}
      dialog=el('dialog','identity-dialog photo-crop-dialog');
      avatarDialog=dialog;
      const heading=el('h2','','Position your photo');
      heading.id='photo-crop-'+crypto.randomUUID(); dialog.setAttribute('aria-labelledby',heading.id);
      const stage=stageFor('Position profile photo'), zoom=sliderFor('Zoom');
      const zoomLabel=el('label','photo-crop-zoom','Zoom'); zoomLabel.append(zoom);
      const hint=el('p','photo-crop-position-hint','Drag to move · pinch to zoom');
      const header=el('div','photo-crop-header');
      const cancel=el('button','photo-crop-dismiss','×'), done=el('button','primary-action','Done');
      cancel.type=done.type='button';
      cancel.setAttribute('aria-label','Cancel photo positioning');
      done.disabled=true; header.append(cancel,heading,done);
      const status=el('p','profile-help');status.setAttribute('role','status');
      dialog.append(header,stage,hint,zoomLabel,status);
      let applying=false;
      dialog.addEventListener('cancel',event=>{if(applying)event.preventDefault()});
      dialog.addEventListener('close',()=>{
        closed=true;controller?.destroy(); URL.revokeObjectURL(url); dialog.remove();
        if(avatarDialog===dialog) avatarDialog=null;
      },{once:true});
      cancel.onclick=()=>dialog.close();
      showScopedDialog(dialog,photo);
      controller=await createPhotoCropper(stage,source,settings,value=>updateZoom(zoom,value));
      if(closed||disposed){controller.destroy();return;}
      wire(stage,zoom,controller); done.disabled=false;
      done.onclick=async()=>{
        if(applying)return;
        applying=true;done.disabled=cancel.disabled=true;stage.inert=zoomLabel.inert=true;onBusy?.(true);
        try {
          const result=await controller.export();
          if(disposed) return;
          await storeImage(result,file); dialog.close();
        } catch(error){status.textContent=error.message||'Could not position this photo. Try again.';}
        finally{applying=false;done.disabled=cancel.disabled=false;stage.inert=zoomLabel.inert=false;onBusy?.(false);}
      };
    }catch(error){
      controller?.destroy();dialog?.close();URL.revokeObjectURL(url);
      if(!closed&&!disposed)setStatus('Could not open this image. Try a different file.',true);
    }
  };
  upload.onchange=()=>{
    const file=upload.files?.[0];upload.value='';
    if(!file)return;
    if(cover)void startCover(()=>file,null,true);else void openAvatar(file);
  };
  const original=()=>originalFile || readImageFile(state?.original || imageRef,mediaOptions);
  const savedSettings=()=>state?.original || originalFile ? state?.crop : null;
  adjust.onclick=async()=>{
    if(cover){void startCover(original,savedSettings());return;}
    adjust.disabled=true;
    try{await openAvatar(await original(),savedSettings());}catch{setStatus('Could not retrieve the original photo. Try again.',true);}
    finally{adjust.disabled=disabled;}
  };
  return {
    photo,image,placeholder,controls:coverControls,
    resumeDraft(){if(cover&&draftPhoto?.pending&&originalFile)void startCover(()=>originalFile,state?.crop,true);},
    async flush(){
      if(!cover)return;
      await pendingCover;
      if(state?.pending && !activeCover) throw Error('Could not restore the cover draft. Choose the cover again or remove it.');
      if(activeCover?.dirty) {
        const current=activeCover;
        await storeImage(await current.controller.export(),current.file);
      }
    },
    destroy(){disposed=true;++coverVersion;pendingCover=null;stopCover();avatarDialog?.close();},
    set disabled(value){disabled=value;updateAdjust();coverControls.inert=value;if(activeCover)activeCover.stage.inert=value;},
  };
}
