 'use strict';
const $=id=>document.getElementById(id),scope='https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive',storageKey='bayit-pwa-test02-config';
let token=null,expires=0,generation=0,busy=false,autoConnecting=false,offlineReady=false,promptEvent=null,pending=null,rows=[],galleries=[],route='home',category='',search='',filterTags=new Set(),filtersOpen=false,variants=new Map(),imageCache=new Map(),imageRequests=new Set(),imageEpoch=0;
const html=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function status(message,kind=''){const el=$('status');el.textContent=message||'';el.className='status'+(kind==='error'?' error':'');if(kind==='error')console.warn('[Bayit]',message);}
function saveConfig(){const client=$('client').value.trim(),raw=$('sheet').value.trim(),match=raw.match(/^https:\/\/docs\.google\.com\/spreadsheets\/d\/([\w-]+)(?:\/|\?|#|$)/),sheet=match?match[1]:raw;if(!/^[A-Za-z0-9._-]+\.apps\.googleusercontent\.com$/.test(client)){status('ID client OAuth incorrect.','error');return null;}if(!/^[A-Za-z0-9_-]{20,}$/.test(sheet)){status('ID Google Sheets incorrect.','error');return null;}$('sheet').value=sheet;try{localStorage.setItem(storageKey,JSON.stringify({client,sheet,originalUrl:($('original-url')?.value||'').trim()}));}catch(_){}return{client,sheet};}
function loadConfig(){try{const c=JSON.parse(localStorage.getItem(storageKey)||'null');if(c&&typeof c.client==='string'&&typeof c.sheet==='string'){$('client').value=c.client;$('sheet').value=c.sheet;if(c.originalUrl)$('original-url').value=c.originalUrl;$('config').open=false;}}catch(_){}}
// Cache privé local (IndexedDB) : données et photos, sans jeton OAuth.
const DB_NAME='bayit-pwa-offline-v1';
function dbOpen(){return new Promise((resolve,reject)=>{const req=indexedDB.open(DB_NAME,1);req.onupgradeneeded=()=>{const db=req.result;db.createObjectStore('data');db.createObjectStore('photos');};req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});}
async function dbGet(store,key){const db=await dbOpen();try{return await new Promise((resolve,reject)=>{const r=db.transaction(store,'readonly').objectStore(store).get(key);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});}finally{db.close();}}
async function dbPut(store,key,value){const db=await dbOpen();try{await new Promise((resolve,reject)=>{const tx=db.transaction(store,'readwrite');tx.objectStore(store).put(value,key);tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});}finally{db.close();}}
async function dbClear(){const db=await dbOpen();try{await new Promise((resolve,reject)=>{const tx=db.transaction(['data','photos'],'readwrite');tx.objectStore('data').clear();tx.objectStore('photos').clear();tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});}finally{db.close();}}
async function loadOffline(){try{const cfg=JSON.parse(localStorage.getItem(storageKey)||'null');if(!cfg?.sheet)return;const saved=await dbGet('data',cfg.sheet);if(!saved||token)return;rows=saved.rows;galleries=saved.galleries;offlineReady=true;route='home';status('Recettes enregistrées sur ce téléphone · consultation hors ligne');render();}catch(e){console.warn('Cache hors ligne indisponible',e);}}
async function prefetchPhotos(){
  if(!token)return;
  const ids=[...new Set(rows.map(r=>driveId(photoRef(r))).filter(Boolean))];
  let cursor=0;
  async function worker(){while(cursor<ids.length&&token&&Date.now()+30000<expires){
    const id=ids[cursor++];
    try{if(await dbGet('photos',id))continue;
      const response=await fetch('https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(id)+'?alt=media',{headers:{Authorization:'Bearer '+token},credentials:'omit',cache:'no-store'});
      if(!response.ok)continue;
      const blob=await response.blob();
      if(blob.type.startsWith('image/')&&blob.size<=15*1024*1024)await dbPut('photos',id,blob);
    }catch(e){console.warn('Photo non sauvegardée hors ligne',id,e);}
  }}
  await Promise.all([worker(),worker(),worker()]);
}
function cacheCurrent(sheet){dbPut('data',sheet,{rows,galleries,updated:Date.now()}).catch(e=>console.warn('Sauvegarde locale impossible',e));}
function showCached(message){if(rows.length||galleries.length){offlineReady=true;route='home';status(message);render();return true;}return false;}
function setBusy(next){busy=next;for(const id of ['connect','reload','save','client','sheet'])$(id).disabled=next;}
function disconnect(message='Compte déconnecté.'){clearPhotos();generation++;if(pending){pending.abort();pending=null;}token=null;expires=0;setBusy(false);$('connect').hidden=false;$('disconnect').hidden=true;$('reload').hidden=true;if(!showCached(message+' · recettes locales disponibles')){route='settings';status(message);render();}}
function connect(silent=false){if(busy)return;const config=saveConfig();if(!config)return;if(!window.google?.accounts?.oauth2){status('Connexion Google indisponible. Vérifie Internet.','error');return;}if(!silent)disconnect('Ouverture de la connexion Google…');else{autoConnecting=true;status('Reconnexion Google en cours…');}const current=generation;setBusy(true);$('disconnect').hidden=false;try{const client=google.accounts.oauth2.initTokenClient({client_id:config.client,scope,include_granted_scopes:false,callback:response=>{if(current!==generation)return;if(response.error||!response.access_token){autoConnecting=false;silent?(setBusy(false),status('Recettes locales disponibles · reconnecte Google si nécessaire.')):disconnect('Google OAuth : '+String(response.error||'aucun jeton retourné').slice(0,120));return;}const requested=scope.split(/\s+/),granted=String(response.scope||'').split(/\s+/).filter(Boolean),missing=requested.filter(x=>!granted.includes(x));if(missing.length){disconnect('Autorisation manquante : '+missing.map(x=>x.includes('/drive.')?'Google Drive':x.endsWith('/spreadsheets')?'Google Sheets':'Autre').join(', ')+'.');return;}autoConnecting=false;try{localStorage.setItem('bayit-pwa-auto-connect','yes');}catch(_){}token=response.access_token;expires=Date.now()+Number(response.expires_in||3600)*1000;$('config').open=false;$('connect').hidden=true;$('reload').hidden=false;$('disconnect').hidden=false;fetchRecipes(config.sheet,current,true);},error_callback:error=>{autoConnecting=false;if(current===generation)silent?(setBusy(false),status('Recettes locales disponibles · reconnexion Google manuelle possible.')):disconnect('Connexion Google interrompue : '+String(error?.type||'fenêtre fermée ou bloquée').slice(0,100));}});client.requestAccessToken({prompt:silent?'none':'select_account'});}catch(_){autoConnecting=false;disconnect(silent?'Connexion automatique indisponible. Appuie sur « Connecter mon compte Google ».':'Impossible d’ouvrir la connexion Google.');}}
function parseData(data){const p=data.valueRanges?.[0]?.values||[],g=data.valueRanges?.[1]?.values||[];galleries=g.slice(1).map(r=>({id:String(r[0]??''),parent:String(r[1]??''),title:String(r[2]??'')}));rows=p.slice(1).map(r=>{let recipe=null;try{recipe=r[6]?JSON.parse(String(r[6])):null;}catch(_){}return{id:String(r[0]??''),parent:String(r[1]??''),title:String(r[2]??''),image:String(r[3]??''),order:Number(r[4])||0,gallery:String(r[5]??''),recipe};});}
async function fetchRecipes(sheet,current,goHome=false){if(!token||Date.now()+30000>=expires){disconnect('Session Google expirée. Reconnecte-toi pour actualiser.');return;}setBusy(true);status('Lecture des recettes…');const ctrl=new AbortController();pending=ctrl;const timer=setTimeout(()=>ctrl.abort(),30000);try{const query=new URLSearchParams();query.append('ranges','Pages!A:G');query.append('ranges','Galeries!A:C');query.set('valueRenderOption','UNFORMATTED_VALUE');const url='https://sheets.googleapis.com/v4/spreadsheets/'+encodeURIComponent(sheet)+'/values:batchGet?'+query;const resp=await fetch(url,{headers:{Authorization:'Bearer '+token},cache:'no-store',signal:ctrl.signal,credentials:'omit'});if(current!==generation)return;if(resp.status===401){disconnect('Session Google expirée. Reconnecte-toi.');return;}if(resp.status===403)throw Error('Accès refusé : vérifie les autorisations Google Sheets.');if(resp.status===404)throw Error('Fichier introuvable. Vérifie l’ID du Google Sheets.');if(resp.status===400)throw Error('Onglets Pages et Galeries introuvables.');if(resp.status===429)throw Error('Limite temporaire Google atteinte.');if(!resp.ok)throw Error('Erreur Google Sheets : '+resp.status);const pendingNew=rows.filter(r=>r.localNew);parseData(await resp.json());for(const item of pendingNew)if(!rows.some(r=>r.id===item.id))rows.push(item);if(current!==generation)return;for(const c of Object.values(newCategoryDrafts()))if(!galleries.some(g=>g.id===c.id))galleries.push(c);offlineReady=true;cacheCurrent(sheet);prefetchPhotos().catch(()=>{});status('Google Sheets actualisé : '+rows.filter(r=>r.recipe).length+' recette(s) récupérée(s) · disponibles hors ligne');if(goHome)route='home';clearPhotos();for(const [id,draft] of Object.entries(recipeDrafts())){const r=page(id);if(r){r.title=draft.data.title;if(draft.data.root)r.parent=draft.data.root;if(draft.data.gallery)r.gallery=draft.data.gallery;applyRecipeQuantity(r.recipe,draft.data);for(const k of ['prep','cook','difficulty']){if(draft.data[k]===null||draft.data[k]==='')delete r.recipe[k];else r.recipe[k]=draft.data[k];}for(const k of ['ingredients','steps'])if(draft.data[k])r.recipe[k]=Array.isArray(draft.base.recipe[k])?draft.data[k]:draft.data[k].join('\n');if(draft.data.variants)r.recipe.variants=structuredClone(draft.data.variants);}}render();for(const id of Object.keys(noteDrafts()))syncNote(id);for(const id of Object.keys(newCategoryDrafts()))await syncNewCategory(id);for(const id of Object.keys(recipeDrafts()))syncRecipeEdit(id);}catch(e){if(current!==generation)return;const message=e.name==='AbortError'?'Chargement trop long.':e instanceof TypeError?'Impossible de joindre Google Sheets.':e.message;if(!showCached(message+' · affichage des recettes enregistrées'))status(message,'error');}finally{clearTimeout(timer);if(current===generation){pending=null;setBusy(false);}}}
// Les images Drive sont stockées localement dans IndexedDB, jamais dans le cache du service worker.
function clearPhotos(){imageEpoch++;for(const x of imageRequests)x.abort();imageRequests.clear();for(const v of imageCache.values())if(v.url?.startsWith('blob:'))URL.revokeObjectURL(v.url);imageCache.clear();}
function driveId(value){const s=String(value||'').trim();if(!s)return null;if(/^[-\w]{20,}$/.test(s))return s;let u;try{u=new URL(s);}catch(_){return null;}if(!['drive.google.com','docs.google.com'].includes(u.hostname))return null;const m=u.pathname.match(/\/(?:file\/d|uc|open)\/([^/?#]+)/);if(m&&/^[-\w]{20,}$/.test(m[1]))return m[1];const id=u.searchParams.get('id');return id&&/^[-\w]{20,}$/.test(id)?id:null;}
function photoRef(r){const d=r.recipe||{};const options=[r.image,d.image,d.photo,d.imageUrl,d.photoUrl,d.cover,d.coverImage];for(const v of options){if(typeof v==='string'&&v.trim())return v.trim();if(v&&typeof v==='object'){const x=v.url||v.id||v.fileId;if(typeof x==='string'&&x.trim())return x.trim();}}return '';}
function photoMarkup(value,alt=''){const ref=String(value||'').trim();if(!ref)return '<div class="cover-empty" aria-label="Aucune photo">◇</div>';const id=driveId(ref);if(id)return `<img class="drive-photo" data-drive-id="${html(id)}" alt="${html(alt)}" loading="lazy"><div class="cover-empty image-wait" aria-hidden="true">◇</div>`;if(/^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(ref)||/^https:\/\/[^\s]+$/i.test(ref)&&!/^https:\/\/(?:drive|docs)\.google\.com\//i.test(ref))return `<img src="${html(ref)}" alt="${html(alt)}" loading="lazy">`;return '<div class="cover-empty" aria-label="Photo non disponible">◇</div>';}
function applyPhoto(id,url){document.querySelectorAll('img[data-drive-id]').forEach(el=>{if(el.dataset.driveId===id){el.src=url;el.onload=()=>el.nextElementSibling?.remove();}});}
function attachPhotos(){document.querySelectorAll('img[data-drive-id]').forEach(async img=>{const id=img.dataset.driveId,cached=imageCache.get(id);if(cached){if(cached.url)applyPhoto(id,cached.url);return;}imageCache.set(id,{pending:true});const epoch=imageEpoch;try{const local=await dbGet('photos',id);if(epoch!==imageEpoch)return;if(local instanceof Blob){const url=URL.createObjectURL(local);imageCache.set(id,{url});applyPhoto(id,url);return;}}catch(_){}if(!token||Date.now()+30000>=expires){imageCache.delete(id);return;}const ctrl=new AbortController();imageRequests.add(ctrl);try{const response=await fetch('https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(id)+'?alt=media',{headers:{Authorization:'Bearer '+token},credentials:'omit',cache:'no-store',signal:ctrl.signal});if(!response.ok)throw Error('Drive '+response.status);const blob=await response.blob();if(!blob.type.startsWith('image/')||blob.size>15*1024*1024)throw Error('Format image non pris en charge');if(epoch!==imageEpoch)return;const url=URL.createObjectURL(blob);imageCache.set(id,{url});applyPhoto(id,url);dbPut('photos',id,blob).catch(()=>{});}catch(e){if(epoch!==imageEpoch||e.name==='AbortError')return;imageCache.set(id,{error:true});console.warn('Photo Drive indisponible',id,e.message);}finally{imageRequests.delete(ctrl);}});}
function page(id){return rows.find(r=>r.id===id)}function rootOf(r){let p=r,seen=new Set();while(p?.parent&&!seen.has(p.id)){seen.add(p.id);const parent=page(p.parent);if(!parent)break;p=parent;}return p?.id||'';}function rootKind(r){const root=rootOf(r);return root==='menage'?'menage':root==='cuisine'?'cuisine':root;}function children(id){return rows.filter(r=>r.parent===id).sort((a,b)=>a.order-b.order)}function recipes(id){return rows.filter(r=>r.recipe&&rootKind(r)===id).sort((a,b)=>a.order-b.order)}
function photoPlaceholder(r){return `<span class="bayit-photo-slot" data-local-photo="${html(r.id)}">${photoMarkup(slotPhotoRef(r),r.title)}</span>`;}
function slotPhotoRef(r){return (route==='recipe:'+r.id&&r.recipe?.bayitPwaCoverId)||photoRef(r);}
async function attachLocalPhotos(){
 for(const slot of document.querySelectorAll('[data-local-photo]')){
  const id=slot.dataset.localPhoto;
  const mode=slot.closest('.detail-cover')?'cover':'gallery';
  const cloudId=mode==='cover'?page(id)?.recipe?.bayitPwaCoverId:null;
  if(cloudId&&driveId(cloudId)&&!slot.querySelector('img[data-drive-id]'))slot.innerHTML=photoMarkup(cloudId,page(id)?.title||'');
  try{
   const hasCloud=!!(mode==='cover'?page(id)?.recipe?.bayitPwaCoverId:driveId(page(id)?.image));
   const blob=hasCloud?null:(await dbGet('photos',`local-${mode}-${id}`)||await dbGet('photos','local-'+id));
   if(!(blob instanceof Blob)||!slot.isConnected)continue;
   const url=URL.createObjectURL(blob);
   const img=document.createElement('img');img.className='bayit-local-photo';img.alt='';
   img.onload=()=>URL.revokeObjectURL(url);
   img.onerror=()=>URL.revokeObjectURL(url);
   img.src=url;slot.replaceChildren(img);
  }catch(e){console.warn('Photo locale',e);}
 }
}

function tags(r){return[...new Set([...(r.recipe?.tags||[]),...(r.recipe?.variants||[]).flatMap(v=>v.fields?.tags||[])])];}function tagClass(t){return /healthy|vég|vegan/i.test(t)?'green':/pessah|pessa'h/i.test(t)?'gold':/linge|halavi|’halavi/i.test(t)?'blue':'';}function card(r){return `<article class="page-card">${r.recipe?favoriteButton(r)+shareButton(r):''}<button class="page-open" data-open="${html(r.id)}"><div class="cover">${photoRef(r)?photoPlaceholder(r):`<img src="icon-192.png" alt="">`}</div><div class="page-card-content"><span>${html(r.title)}</span><span>›</span></div></button>${r.recipe&&tags(r).length?`<div class="card-tags">${tags(r).map(t=>`<span class="tag ${tagClass(t)}">${html(t)}</span>`).join('')}</div>`:''}</article>`;}
function renderHome(){const roots=children('');const top=roots.filter(x=>!x.recipe);$('content').innerHTML=`<h1>Accueil</h1><div class="grid">${top.map(card).join('')}</div>`;}
function renderCategory(id){const p=page(id),gs=galleries.filter(g=>g.parent===id),items=recipes(id);if(!p){$('content').innerHTML='<p class="empty">Cette page n’existe plus.</p>';return;}const q=search.toLocaleLowerCase('fr');const matches=r=>(!q||r.title.toLocaleLowerCase('fr').includes(q))&&[...filterTags].every(t=>tags(r).includes(t));const active=category;const availableTags=[...new Set(items.flatMap(tags))];$('content').innerHTML=`<div class="banner ${id==='menage'?'menage':''}">${photoRef(p)?photoPlaceholder(p):'<div class="cover-empty" aria-label="Couverture indisponible">◇</div>'}</div><h1 class="page-title">${html(p.title)}</h1><nav class="chips" aria-label="Catégories"><button class="chip ${!active?'active':''}" data-cat="">Tout</button>${gs.map(g=>`<button class="chip ${active===g.id?'active':''}" data-cat="${html(g.id)}">${html(g.title)}</button>`).join('')}</nav>${availableTags.length?`<div class="filter-area"><button class="filter-toggle" type="button" data-filter-toggle aria-expanded="${filtersOpen}"><svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 7h16M4 12h16M4 17h16"/><circle cx="9" cy="7" r="2" fill="var(--bg)"/><circle cx="15" cy="12" r="2" fill="var(--bg)"/><circle cx="10" cy="17" r="2" fill="var(--bg)"/></svg> Filtrer${filterTags.size?` <small>(${filterTags.size})</small>`:''}</button><div class="filters" ${filtersOpen?'':'hidden'}>${availableTags.map(t=>`<button class="filter ${filterTags.has(t)?'active':''}" data-tag="${html(t)}">${html(t)}</button>`).join('')}</div></div>`:''}${gs.filter(g=>!active||active===g.id).map(g=>{const rs=items.filter(r=>r.gallery===g.id&&matches(r));return `<section class="category-section"><button class="category-head" data-fold="${html(g.id)}"><span>${html(g.title)}</span><small>${rs.length} recette${rs.length>1?'s':''}　</small></button><div class="grid" data-grid="${html(g.id)}" ${rs.length?'':'hidden'}>${rs.map(card).join('')}</div></section>`;}).join('')}${gs.length&&!active?(()=>{const known=new Set(gs.map(g=>g.id));const unassigned=items.filter(r=>!known.has(r.gallery)&&matches(r));return unassigned.length?`<section class="category-section"><div class="category-head"><span>Sans catégorie</span><small>${unassigned.length} recette${unassigned.length>1?'s':''}</small></div><div class="grid">${unassigned.map(card).join('')}</div></section>`:'';})():''}${!gs.length?`<div class="grid">${items.filter(matches).map(card).join('')||'<p class="empty">Aucune recette.</p>'}</div>`:''}`;}
function effective(r){const id=variants.get(r.id)||'',v=r.recipe?.variants?.find(v=>v.id===id);return v?{...r.recipe,...(v.fields||{})}:r.recipe;}function listLines(v){return Array.isArray(v)?v:typeof v==='string'?v.split(/\r?\n/).filter(Boolean):[];}
// État de consultation propre à cet appareil, sans écriture sur le Google Sheets.
function localKey(suffix){let sheet='';try{sheet=JSON.parse(localStorage.getItem(storageKey)||'{}').sheet||'';}catch(_){}return 'bayit-pwa-'+suffix+'-'+sheet;}
function readLocal(suffix,fallback){try{return JSON.parse(localStorage.getItem(localKey(suffix))||'null')??fallback;}catch(_){return fallback;}}
function writeLocal(suffix,value){try{localStorage.setItem(localKey(suffix),JSON.stringify(value));}catch(e){console.warn('Enregistrement local indisponible',e);}}
function favoriteIds(){return readLocal('favorites',[]);}
function favoriteButton(r){const selected=favoriteIds().includes(r.id);return `<button class="favorite-toggle ${selected?'selected':''}" type="button" data-favorite="${html(r.id)}" aria-label="${selected?'Retirer des favoris':'Ajouter aux favoris'}" aria-pressed="${selected}"><svg viewBox="0 0 24 24" width="21" height="21" aria-hidden="true" fill="${selected?'currentColor':'none'}" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8Z"/></svg></button>`;}
function shareButton(r){return `<button class="share-toggle" data-share="${html(r.id)}" type="button" aria-label="Partager la recette"><svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.7 10.6 6.6-4.1m-6.6 9 6.6 3.1"/></svg></button>`;}
function attachShares(){document.querySelectorAll('[data-share]').forEach(b=>b.onclick=async()=>{const r=page(b.dataset.share);if(!r)return;const url=location.origin+location.pathname+'#recipe='+encodeURIComponent(r.id);try{if(navigator.share)await navigator.share({title:r.title,url});else if(navigator.clipboard)await navigator.clipboard.writeText(url);else prompt('Lien à copier',url);}catch(e){if(e.name!=='AbortError')console.warn('Partage',e);}});}
const amounts=new Map();
function amountInfo(d){const raw=Number(d.servings??d.volume??d.quantity??0);const unit=String(d.servingUnit||d.unit||'').toLowerCase();if(!Number.isFinite(raw)||raw<=0)return null;let label=unit==='pieces'?'pièces':unit==='g'||unit==='grammes'?'g':unit==='kg'?'kg':unit==='l'||unit==='litres'?'L':unit==='ml'?'ml':unit==='personnes'||unit==='persons'||unit==='pers'?'pers.':d.volume!=null?'ml':'pers.';return {raw,label};}
function scaledLine(line,ratio){if(Math.abs(ratio-1)<.00001)return String(line);return String(line).replace(/(^|[^\w\d])([0-9]+(?:[.,][0-9]+)?)(?=\s*(?:g|kg|ml|cl|l|L|cuill|c\.|cà|pièce|pincée|sachet|œuf|oeuf|tranche|verre|tasse|amande|cacahuète)\b)/gi,(m,p,n)=>{const v=Number(n.replace(',','.'))*ratio;return p+(Number.isInteger(v)?String(v):String(Math.round(v*100)/100).replace('.',','));});}
function progressUpdate(){const list=[...document.querySelectorAll('.detail [data-check^="steps-"]')],done=list.filter(x=>x.checked).length,percent=list.length?Math.round(done*100/list.length):0;const n=document.querySelector('[data-progress-number]'),bar=document.querySelector('[data-progress-bar]');if(n)n.textContent=percent+' %';if(bar)bar.style.width=percent+'%';}
const noteSaveTimers=new Map();
function noteDrafts(){return readLocal('notes-drafts',{});}
function notesCurrent(r){const drafts=noteDrafts();return Object.prototype.hasOwnProperty.call(drafts,r.id)?drafts[r.id].text:notesOf(r);}
function noteFeedback(message,kind=''){const e=document.querySelector('[data-note-status]');if(e){e.textContent=message;e.dataset.kind=kind;}}
function openNotesEditor(){
 const id=route.slice(7),r=page(id);if(!r)return;
 document.querySelector('#notes-dialog')?.remove();
 const dialog=document.createElement('dialog');dialog.id='notes-dialog';dialog.className='notes-dialog';
 dialog.innerHTML='<form method="dialog" class="notes-dialog-inner"><h2>Mes notes</h2><textarea id="notes-dialog-text" aria-label="Mes notes"></textarea><p class="note-status" id="notes-dialog-status" role="status"></p><div class="notes-dialog-actions"><button type="button" class="secondary" id="notes-cancel">Annuler</button><button type="button" id="notes-save">Enregistrer</button></div></form>';
 document.body.append(dialog);
 const ta=dialog.querySelector('textarea');ta.value=notesCurrent(r);
 const initial=ta.value;
 const save=async()=>{
  const drafts=noteDrafts();
  if(ta.value!==initial){drafts[id]={base:drafts[id]?.base??notesOf(r),text:ta.value};writeLocal('notes-drafts',drafts);}
  dialog.close();dialog.remove();render();updateCreationChrome();
  if(ta.value!==initial)await syncNote(id);
 };
 dialog.querySelector('#notes-save').onclick=save;
 dialog.querySelector('#notes-cancel').onclick=()=>{dialog.close();dialog.remove();};
 dialog.addEventListener('cancel',()=>dialog.remove());
 dialog.showModal();ta.focus();
}
async function syncNote(id){const r=page(id),draft=noteDrafts()[id];if(!r||!draft)return;if(!token||Date.now()+30000>=expires){noteFeedback('Note enregistrée localement · reconnecte Google pour synchroniser');return;}const cfg=JSON.parse(localStorage.getItem(storageKey)||'{}');if(!cfg.sheet){noteFeedback('Configuration Google manquante');return;}
try{
 noteFeedback('Synchronisation…');
 const base='https://sheets.googleapis.com/v4/spreadsheets/'+encodeURIComponent(cfg.sheet)+'/values/';
 const headers={Authorization:'Bearer '+token};
 const resp=await fetch(base+encodeURIComponent('Pages!A:G'),{headers,cache:'no-store'});
 if(!resp.ok)throw Error('Lecture Google '+resp.status);
 const data=await resp.json();const vals=data.values||[];
 const index=vals.findIndex((v,i)=>i>0&&String(v[0]??'')===id);
 if(index<0)throw Error('Recette introuvable dans Google Sheets');
 const old=vals[index][6]||'{}';const recipe=JSON.parse(old);
 const remote=recipe.personalNotes??recipe.notes??recipe.myNotes??'';
 const normalized=typeof remote==='string'?remote:notesOf({recipe});
 if(normalized!==draft.base){noteFeedback('Conflit : notes modifiées ailleurs. Brouillon conservé.','error');return;}
 recipe.personalNotes=draft.text;
 const target='Pages!G'+(index+1);
 const result=await fetch(base+encodeURIComponent(target)+'?valueInputOption=RAW',{method:'PUT',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({range:target,majorDimension:'ROWS',values:[[JSON.stringify(recipe)]]})});
 if(!result.ok)throw Error('Écriture Google '+result.status);
 r.recipe=recipe;
 const drafts=noteDrafts();if(drafts[id]?.text===draft.text){delete drafts[id];writeLocal('notes-drafts',drafts);}
 cacheCurrent(cfg.sheet);
 noteFeedback('Synchronisé ✓','success');
}catch(e){noteFeedback('Note enregistrée localement · synchronisation échouée : '+e.message,'error');}
}
function notesOf(r){const d=r.recipe||{};const raw=d.personalNotes??d.notes??d.myNotes??null;if(typeof raw==='string')return raw;if(Array.isArray(raw))return raw.map(x=>typeof x==='string'?x:x?.text||x?.content||'').filter(Boolean).join('\n');if(raw&&typeof raw==='object')return String(raw.text??raw.content??raw.note??'');return '';}
function detailStateKey(id){return id+':'+(variants.get(id)||'base');}
function attachDetailControls(){const id=route.startsWith('recipe:')?route.slice(7):'';if(!id)return;const state=readLocal('checks',{}),key=detailStateKey(id);document.querySelectorAll('[data-check]').forEach(input=>{input.checked=!!state[key]?.[input.dataset.check];input.onchange=()=>{const all=readLocal('checks',{});all[key]??={};all[key][input.dataset.check]=input.checked;writeLocal('checks',all);progressUpdate();};});progressUpdate();document.querySelectorAll('[data-reset-checks]').forEach(b=>b.onclick=()=>{const all=readLocal('checks',{});delete all[key];writeLocal('checks',all);document.querySelectorAll('[data-check]').forEach(x=>x.checked=false);progressUpdate();});}
function attachFavoriteControls(){document.querySelectorAll('[data-favorite]').forEach(b=>b.onclick=()=>{const id=b.dataset.favorite;const ids=new Set(favoriteIds());ids.has(id)?ids.delete(id):ids.add(id);writeLocal('favorites',[...ids]);render();});}
function renderDetail(id){const r=page(id);if(!r?.recipe){$('content').innerHTML='<p>Recette introuvable.</p>';return;}const d=effective(r),v=r.recipe.variants||[],info=amountInfo(d),amount=amounts.get(detailStateKey(id))||info?.raw,food=d.type!=='menage';const ratio=info?amount/info.raw:1;
$('content').innerHTML=`<article class="detail"><div class="detail-cover"><div class="cover">${photoPlaceholder(r)}</div>${shareButton(r)}${favoriteButton(r)}</div><h1>${html(r.title)}</h1><div class="meta">${d.prep!=null?`<span>Préparation ${html(d.prep)} min</span>`:''}${d.cook!=null?`<span>Cuisson ${html(d.cook)} min</span>`:''}${d.difficulty?`<span>${html(d.difficulty)}</span>`:''}</div><div class="card-tags detail-tags">${tags(r).map(t=>`<span class="tag ${tagClass(t)}">${html(t)}</span>`).join('')}</div>${v.length?`<section class="detail-section"><h2>Variante</h2><div class="variant-buttons">${[{id:'',name:r.recipe.baseName||'Classique'},...v].map(x=>`<button data-variant="${html(x.id)}" class="${(variants.get(id)||'')===x.id?'active':''}">${html(x.name)}</button>`).join('')}</div></section>`:''}
${[['ingredients','Ingrédients'],['steps',food?'Préparation':'Étapes']].map(([key,title])=>`<section class="detail-section"><div class="section-heading"><h2>${title}</h2>${key==='ingredients'&&info?`<div class="amount-picker"><button data-amount="minus" type="button" aria-label="Diminuer">−</button><span>${html(amount)} ${html(info.label)}</span><button data-amount="plus" type="button" aria-label="Augmenter">+</button></div>`:''}</div>${listLines(d[key]).map((line,i)=>`<label class="check-row"><input type="checkbox" data-check="${key}-${i}"><span>${html(key==='ingredients'?scaledLine(line,ratio):line)}</span></label>`).join('')||'<p class="empty">Aucune information.</p>'}</section>`).join('')}
${[['usage','Utilisation'],['precautions','Précautions'],['storage','Conservation']].filter(([key])=>d[key]).map(([key,title])=>`<section class="detail-section"><h2>${title}</h2><p>${html(d[key])}</p></section>`).join('')}
<div class="progress-block"><div class="progress-head"><span>Progression</span><div><span data-progress-number>0 %</span><button data-reset-checks class="progress-reset" type="button" aria-label="Réinitialiser les coches" title="Réinitialiser les coches">↶</button></div></div><div class="progress-track"><div data-progress-bar></div></div></div>
<section class="personal-notes ${notesCurrent(r).trim()?'has-notes':'no-notes'}"><h2><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="3" width="15" height="18" rx="2"/><path d="M9 3v18M2 7h6M2 12h6M2 17h6M12 9h5M12 13h5"/></svg> Mes notes</h2><button class="notes-edit" type="button" data-edit-notes aria-label="Modifier mes notes" title="Modifier mes notes">✎</button>${notesCurrent(r)?`<p class="note-content">${html(notesCurrent(r))}</p>`:'<p class="empty">Aucune note.</p>'}<p class="note-status" data-note-status role="status"></p></section><button class="floating-edit" data-edit-original type="button" aria-label="Modifier toute la recette" title="Modifier toute la recette"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="m4 20 4.7-1 10.6-10.6a2.1 2.1 0 0 0-3-3L5.7 16 4 20Z"/><path d="m14.7 7.1 3 3"/></svg></button></article>`;}

function renderSearch(){const q=search.trim().toLocaleLowerCase('fr');const items=rows.filter(r=>r.recipe&&(!q||r.title.toLocaleLowerCase('fr').includes(q)));$('content').innerHTML='<div class="search-results">'+(q?`<p class="search-count">${items.length} recette${items.length>1?'s':''}</p>`:'')+`<div class="grid">${items.map(card).join('')||'<p class="empty">Aucune recette trouvée.</p>'}</div></div>`;}
function renderFavorites(){const ids=favoriteIds();const items=rows.filter(r=>r.recipe&&ids.includes(r.id));$('content').innerHTML='<h1>Favoris</h1>'+(items.length?`<div class="grid">${items.map(card).join('')}</div>`:'<p class="empty">Aucune recette favorite sur cet appareil.</p>');}
function render(){const ready=!!token||offlineReady;const showSettings=route==='settings'||(!ready&&route!=='create'&&!route.startsWith('edit:'));$('settings').hidden=!showSettings;$('content').hidden=showSettings;$('search-toggle').hidden=showSettings;$('search-box').hidden=showSettings||!searchOpen;$('back').hidden=showSettings||route==='home';$('menu').hidden=false;$('drawer').hidden=true;$('drawer-shade').hidden=true;document.querySelectorAll('.bottom-nav [data-nav]').forEach(b=>b.classList.toggle('active',b.dataset.nav===(showSettings?'settings':route==='favorites'?'favorites':'home')));refreshConfigAccess();if(showSettings)return;if(route==='create'){renderCreatePage();updateCreationChrome();return;}if(route.startsWith('edit:')){renderEditPage();updateCreationChrome();return;}if(route==='home')renderHome();else if(route==='favorites')renderFavorites();else if(route==='search')renderSearch();else if(route.startsWith('recipe:'))renderDetail(route.slice(7));else renderCategory(route);document.querySelectorAll('[data-open]').forEach(b=>b.onclick=()=>navigate(b.dataset.open));document.querySelectorAll('[data-cat]').forEach(b=>b.onclick=()=>{const strip=document.querySelector('.chips');const offset=strip?.scrollLeft||0;category=b.dataset.cat;render();const next=document.querySelector('.chips');if(next)next.scrollLeft=offset;});document.querySelectorAll('[data-filter-toggle]').forEach(b=>b.onclick=()=>{filtersOpen=!filtersOpen;render();});document.querySelectorAll('[data-tag]').forEach(b=>b.onclick=()=>{const strip=document.querySelector('.chips');const offset=strip?.scrollLeft||0;const t=b.dataset.tag;filterTags.has(t)?filterTags.delete(t):filterTags.add(t);render();const next=document.querySelector('.chips');if(next)next.scrollLeft=offset;});document.querySelectorAll('[data-fold]').forEach(b=>b.onclick=()=>{const g=document.querySelector(`[data-grid="${CSS.escape(b.dataset.fold)}"]`);if(g){g.hidden=!g.hidden;}});document.querySelectorAll('[data-variant]').forEach(b=>b.onclick=()=>{variants.set(route.slice(7),b.dataset.variant);render();});attachPhotos();attachLocalPhotos();attachFavoriteControls();attachDetailControls();attachShares();document.querySelectorAll('[data-amount]').forEach(b=>b.onclick=()=>{const id=route.slice(7),r=page(id),info=amountInfo(effective(r));if(!info)return;const key=detailStateKey(id),current=amounts.get(key)||info.raw;const step=info.label==='pers.'||info.label==='pièces'?1:info.label==='kg'||info.label==='L'?0.1:info.label==='g'?25:50;amounts.set(key,Math.max(step,Math.round((current+(b.dataset.amount==='plus'?step:-step))*100)/100));render();});document.querySelectorAll('[data-edit-original]').forEach(b=>b.onclick=()=>{editReturnRoute=route;editorDirty=false;editorScreen=null;route='edit:'+route.slice(7);history.pushState({bayit:true,to:route},'');render();window.scrollTo(0,0);});document.querySelectorAll('[data-edit-notes]').forEach(b=>b.onclick=openNotesEditor);}
let createScreen=null, editorScreen=null, editorDirty=false, editReturnRoute='home';
let searchOpen=false;let suppressHistory=false;history.replaceState({bayit:true,to:'home'},'');function canLeaveEdit(){if(!route.startsWith('edit:'))return true;if(editorDirty&&!window.confirm('Abandonner les modifications non enregistrées ?'))return false;editorDirty=false;editorScreen=null;return true;}
function navigate(to){closeDrawer();if(to==='add'){if(!canLeaveEdit())return;createScreen={stage:'type',root:'cuisine'};route='create';history.pushState({bayit:true,to:route,create:{...createScreen}},'');render();window.scrollTo(0,0);return;}if(!canLeaveEdit())return;if(to==='settings'||to==='favorites'||to==='home'||to==='search'){route=to;}else{const p=page(to);if(!p)return;route=p.recipe?'recipe:'+p.id:p.id;category='';filterTags.clear();filtersOpen=false;}if(to!=='search'){search='';$('search').value='';searchOpen=false;}if(!suppressHistory)history.pushState({bayit:true,to:route},'');render();window.scrollTo(0,0);}function applyRecipeQuantity(recipe,data){if(!Object.prototype.hasOwnProperty.call(data,'quantity'))return;const key=data.quantityKey||'servings';if(data.quantity===null||!Number.isFinite(data.quantity)||data.quantity<=0)return;recipe[key]=data.quantity;recipe.servingUnit=data.unit||'personnes';if(key==='servings'){delete recipe.volume;delete recipe.quantity;}else if(key==='volume'){delete recipe.servings;delete recipe.quantity;}else{delete recipe.servings;delete recipe.volume;}}
function recipeDrafts(){return readLocal('recipe-drafts',{});}
function newCategoryDrafts(){return readLocal('new-category-drafts',{});}
async function syncNewCategory(id){
 const drafts=newCategoryDrafts(),d=drafts[id];if(!d)return false;
 const cfg=JSON.parse(localStorage.getItem(storageKey)||'{}');
 if(!token||Date.now()+30000>=expires||!cfg.sheet)return false;
 try{
  const base='https://sheets.googleapis.com/v4/spreadsheets/'+encodeURIComponent(cfg.sheet)+'/values/';
  const headers={Authorization:'Bearer '+token};
  const res=await fetch(base+encodeURIComponent('Galeries!A:C'),{headers,cache:'no-store'});
  if(!res.ok)throw Error('Lecture catégories '+res.status);
  const remote=(await res.json()).values||[];
  const existing=remote.find((r,i)=>i>0&&String(r[0]||'')===id);
  if(existing){
   if(String(existing[1]||'')!==d.parent||String(existing[2]||'')!==d.title)throw Error('Conflit de catégorie');
  }else{
   if(remote.some((r,i)=>i>0&&String(r[1]||'')===d.parent&&String(r[2]||'').trim().toLocaleLowerCase('fr')===d.title.toLocaleLowerCase('fr')))throw Error('Une catégorie du même nom existe déjà sur Google');
   const url=base+encodeURIComponent('Galeries!A:C')+ '?valueInputOption=RAW&insertDataOption=INSERT_ROWS';
   const put=await fetch(url,{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({values:[[id,d.parent,d.title]]})});
   if(!put.ok)throw Error('Création catégorie '+put.status);
  }
  const latest=newCategoryDrafts();if(latest[id]?.title===d.title){delete latest[id];writeLocal('new-category-drafts',latest);}
  return true;
 }catch(e){console.warn('Catégorie en attente :',e);return false;}
}

// TEST59 : un seul retour dans le header et sélection Ajouter pendant la création.
function updateCreationChrome(){
 const active=route==='create'||route.startsWith('edit:');
 const back=document.getElementById('back');if(back)back.hidden=!active&&route==='home';
 document.querySelectorAll('.bottom-nav [data-nav]').forEach(b=>b.classList.toggle('active',b.dataset.nav===(active?'add':route==='favorites'?'favorites':'home')));
}
function closeCreationStep(){
 if(route==='create'||route.startsWith('edit:')){
  // Les écrans Créer / Modifier sont des entrées de l'historique Android.
  // Le bouton du header et Retour Android empruntent le même chemin.
  if(history.state?.bayit&&history.length>1){history.back();return true;}
  if(route.startsWith('edit:'))return leaveEditor();
  navigate('home');return true;
 }
 return false;
}
function leaveEditor(){
 if(editorDirty&&!window.confirm('Abandonner les modifications non enregistrées ?'))return false;
 editorDirty=false;const id=route.slice(5),r=page(id);
 if(r?.localNew&&!recipeDrafts()[id])rows=rows.filter(x=>x.id!==id);
 const target=r?.localNew?'create':(editReturnRoute||'recipe:'+id);
 route=target;editorScreen=null;render();window.scrollTo(0,0);return true;
}
function enhanceRecipeSelects(form){
 for(const name of ['root','unit','difficulty']){
  const select=form.elements[name];if(!select||select.dataset.enhanced)return;
  select.dataset.enhanced='1';select.classList.add('bayit-native-hidden');
  const trigger=document.createElement('button');trigger.type='button';trigger.className='bayit-select-trigger';
  trigger.setAttribute('aria-haspopup','listbox');
  const refresh=()=>{trigger.textContent=(select.selectedOptions[0]?.textContent||'Choisir')+'  ▾';};
  select.addEventListener('change',refresh);select.after(trigger);refresh();
  trigger.onclick=()=>{
   document.querySelector('.bayit-select-sheet')?.remove();
   const panel=document.createElement('div');panel.className='bayit-select-sheet';panel.setAttribute('role','dialog');
   const heading=document.createElement('div');heading.className='bayit-select-heading';
   const label=select.closest('label');heading.textContent=label?.childNodes[0]?.textContent?.trim()||'Choisir';
   const close=document.createElement('button');close.type='button';close.textContent='×';close.setAttribute('aria-label','Fermer');close.onclick=()=>panel.remove();heading.append(close);panel.append(heading);
   const list=document.createElement('div');list.className='bayit-select-options';list.setAttribute('role','listbox');
   for(const option of select.options){
    const item=document.createElement('button');item.type='button';item.className='bayit-select-option';item.setAttribute('role','option');
    item.setAttribute('aria-selected',String(option.value===select.value));
    item.textContent=option.textContent;
    if(option.value===select.value)item.classList.add('selected');
    item.onclick=()=>{select.value=option.value;select.dispatchEvent(new Event('change',{bubbles:true}));panel.remove();};list.append(item);
   }
   panel.append(list);document.body.append(panel);
  };
 }
}
function editRecipe(){
 const id=route.startsWith('edit:')?route.slice(5):route.startsWith('recipe:')?route.slice(7):'',r=page(id);if(!r?.recipe)return;
 const isNew=!!r.localNew;
 document.querySelector('#recipe-edit-dialog')?.remove();
 const dialog=document.createElement('section');dialog.id='recipe-edit-dialog';dialog.className='notes-dialog recipe-edit-dialog bayit-real-page';
 dialog.innerHTML=`<form method="dialog" class="notes-dialog-inner"><div class="bayit-page-heading"><h2>${isNew?'Ajouter une recette':'Modifier la recette'}</h2></div><section class="recipe-photo-editor"><h3>Photo de la recette</h3><div class="recipe-photo-actions"><button type="button" id="recipe-photo-pick">Importer une photo</button><button type="button" id="recipe-photo-remove" hidden>Retirer la photo locale</button></div><input id="recipe-photo-input" type="file" accept="image/*" hidden><div class="recipe-photo-crops"><div class="recipe-photo-crop" data-photo-mode="gallery"><h4>Image de galerie</h4><div class="recipe-photo-preview photo-preview-gallery" data-photo-preview="gallery"><span>Aperçu de la galerie</span></div><label class="recipe-photo-zoom">Zoom <output data-zoom-output="gallery">0 %</output><input type="range" data-photo-zoom="gallery" min="1" max="3" step=".01" value="1"></label><button type="button" class="photo-reset" data-photo-reset="gallery">Réinitialiser</button></div><div class="recipe-photo-crop" data-photo-mode="cover"><h4>Couverture de la fiche</h4><div class="recipe-photo-preview photo-preview-cover" data-photo-preview="cover"><span>Aperçu de la fiche</span></div><label class="recipe-photo-zoom">Zoom <output data-zoom-output="cover">0 %</output><input type="range" data-photo-zoom="cover" min="1" max="3" step=".01" value="1"></label><button type="button" class="photo-reset" data-photo-reset="cover">Réinitialiser</button></div></div><button type="button" id="recipe-photo-sync" class="secondary" hidden>Synchroniser les deux photos sur Google Drive</button><p id="recipe-photo-sync-status" role="status" aria-live="polite"></p><p class="recipe-photo-hint">Chaque cadrage est indépendant : fais glisser l’image et règle le zoom pour la galerie puis pour la fiche. Les deux cadrages sont envoyés automatiquement sur Google Drive lorsque tu enregistres la recette et que Google est connecté.</p></section><div class="bayit-editor-section-heading"><h3>Informations de la recette</h3><p>Complète les informations avant d’enregistrer.</p></div><label>Titre<input name="title" required maxlength="200"></label><div class="recipe-edit-grid"><label>Préparation (min)<input name="prep" inputmode="numeric" type="number" min="0" step="1"></label><label>Cuisson (min)<input name="cook" inputmode="numeric" type="number" min="0" step="1"></label></div><div class="recipe-edit-grid"><label>Page<select name="root" id="recipe-root"></select></label><label>Catégorie<select name="gallery" id="recipe-gallery"></select></label></div><div class="recipe-edit-grid"><label>Quantité de référence<input name="quantity" type="number" min="0.01" step="any" inputmode="decimal"></label><label>Unité<select name="unit"><option value="personnes">Personnes</option><option value="g">g</option><option value="kg">kg</option><option value="ml">ml</option><option value="l">L</option><option value="pieces">Pièces</option></select></label></div><label>Difficulté<select name="difficulty" aria-label="Difficulté"><option value="">—</option><option value="Facile">Facile</option><option value="Moyenne">Moyenne</option><option value="Difficile">Difficile</option></select></label><div class="bayit-editor-section-heading"><h3>Tags</h3><p>Choisis les caractéristiques de ta recette.</p></div><div class="recipe-tags-editor"><div id="recipe-tags-chips" class="recipe-tags-groups"></div></div><section class="recipe-variant-editor"><h3>Variantes</h3><div class="recipe-variant-tabs" id="recipe-variant-tabs"></div><button type="button" class="recipe-variant-add" id="recipe-variant-add" aria-label="Ajouter une variante" title="Ajouter une variante">+</button><div class="recipe-variant-name" id="recipe-variant-name-wrap" hidden><label>Nom de la variante<input type="text" id="recipe-variant-name" maxlength="80" placeholder="Ex. : Sans lait"></label></div></section><div class="bayit-editor-section-heading"><h3>Préparation</h3><p>Un ingrédient ou une étape par ligne.</p></div><div class="recipe-edit-lines"><label for="recipe-ingredients">Ingrédients</label><textarea id="recipe-ingredients" class="recipe-edit-multiline" rows="8" placeholder="Un ingrédient par ligne"></textarea></div><div class="recipe-edit-lines"><label for="recipe-steps">Étapes</label><textarea id="recipe-steps" class="recipe-edit-multiline" rows="10" placeholder="Une étape par ligne"></textarea></div><p class="recipe-edit-hint">Les changements restent sur cet appareil en cas d’échec de synchronisation.</p><div class="notes-dialog-actions"><button type="button" id="recipe-cancel">Annuler</button><button type="button" id="recipe-save">Enregistrer</button></div></form>`;
 $('content').replaceChildren(dialog);
 const form=dialog.querySelector('form'),saved=recipeDrafts()[id];
 const current=saved?.data||{title:r.title,prep:r.recipe.prep,cook:r.recipe.cook,difficulty:r.recipe.difficulty};
 for(const name of ['title','prep','cook'])form.elements[name].value=current[name]??'';const difficulty=String(current.difficulty??'');if(difficulty&&!Array.from(form.elements.difficulty.options).some(o=>o.value===difficulty)){const opt=document.createElement('option');opt.value=difficulty;opt.textContent=difficulty;form.elements.difficulty.append(opt);}form.elements.difficulty.value=difficulty;
 const rootSelect=form.elements.root, gallerySelect=form.elements.gallery;
 const roots=rows.filter(x=>!x.recipe&&!x.parent&&galleries.some(g=>g.parent===x.id));
 rootSelect.innerHTML=roots.map(x=>`<option value="${html(x.id)}">${html(x.title)}</option>`).join('');
 const currentRoot=saved?.data?.root??rootOf(r),currentGallery=saved?.data?.gallery??r.gallery;
 if(roots.some(x=>x.id===currentRoot))rootSelect.value=currentRoot;
 // Le select natif reste la source de vérité pour l'enregistrement, mais est masqué visuellement.
 gallerySelect.classList.add('bayit-native-hidden');
 const galleryLabel=gallerySelect.closest('label');
 const pickerButton=document.createElement('button');pickerButton.type='button';pickerButton.className='bayit-category-trigger';pickerButton.setAttribute('aria-label','Choisir une catégorie');
 galleryLabel.append(pickerButton);
 function updateCategoryButton(){const option=gallerySelect.selectedOptions[0];pickerButton.textContent=option?.textContent||'Sans catégorie';}
 function refreshGallery(selected){
  const list=galleries.filter(g=>g.parent===rootSelect.value);
  gallerySelect.innerHTML='<option value="">Sans catégorie</option>'+list.map(g=>`<option value="${html(g.id)}">${html(g.title)}</option>`).join('');
  gallerySelect.value=list.some(g=>g.id===selected)?selected||'':'';
  updateCategoryButton();
 }
 refreshGallery(currentGallery);
 rootSelect.addEventListener('change',()=>refreshGallery(''));
 function openCategoryName(){
  const modal=document.createElement('dialog');modal.className='notes-dialog bayit-category-name-dialog';
  modal.innerHTML='<form method="dialog" class="notes-dialog-inner"><h2>Nouvelle catégorie</h2><label for="bayit-category-name">Nom de la catégorie</label><input id="bayit-category-name" maxlength="100" placeholder="Ex. : Soupes" autocomplete="off"><p class="bayit-category-error" role="alert"></p><div class="notes-dialog-actions"><button type="button" class="secondary" data-cancel>Annuler</button><button type="button" data-confirm>Créer</button></div></form>';
  document.body.append(modal);
  const input=modal.querySelector('input');
  const close=()=>{modal.close();modal.remove();};
  modal.querySelector('[data-cancel]').onclick=close;
  modal.querySelector('[data-confirm]').onclick=()=>{
   const title=input.value.trim();if(!title){modal.querySelector('.bayit-category-error').textContent='Saisis un nom de catégorie.';input.focus();return;}
   const parent=rootSelect.value;
   const duplicate=galleries.find(g=>g.parent===parent&&g.title.toLocaleLowerCase('fr')===title.toLocaleLowerCase('fr'));
   if(duplicate){refreshGallery(duplicate.id);close();return;}
   const id='gal-'+(crypto.randomUUID?crypto.randomUUID():Date.now().toString(36));
   const item={id,parent,title};galleries.push(item);
   const drafts=newCategoryDrafts();drafts[id]=item;writeLocal('new-category-drafts',drafts);
   const cfg=JSON.parse(localStorage.getItem(storageKey)||'{}');if(cfg.sheet)cacheCurrent(cfg.sheet);
   refreshGallery(id);close();
   syncNewCategory(id).then(ok=>{if(!ok){const hint=dialog.querySelector('.recipe-edit-hint');if(hint)hint.textContent='Nouvelle catégorie conservée sur cet appareil ; synchronisation Google en attente.';}});
  };
  modal.addEventListener('cancel',e=>{e.preventDefault();close();});
  modal.showModal();input.focus();
 }
 function openCategoryPicker(){
  const modal=document.createElement('dialog');modal.className='notes-dialog bayit-category-picker';
  modal.innerHTML='<div class="bayit-category-picker-inner"><h2>Catégorie</h2><div class="bayit-category-choices"></div><button type="button" class="bayit-category-new">＋ Nouvelle catégorie</button><div class="notes-dialog-actions"><button type="button" class="secondary" data-close>Annuler</button></div></div>';
  document.body.append(modal);
  const list=modal.querySelector('.bayit-category-choices');
  const choices=[{id:'',title:'Sans catégorie'},...galleries.filter(g=>g.parent===rootSelect.value)];
  const close=()=>{modal.close();modal.remove();};
  for(const item of choices){const btn=document.createElement('button');btn.type='button';btn.className='bayit-category-choice';btn.textContent=item.title;if(item.id===gallerySelect.value)btn.setAttribute('aria-current','true');btn.onclick=()=>{gallerySelect.value=item.id;updateCategoryButton();close();};list.append(btn);}
  modal.querySelector('.bayit-category-new').onclick=()=>{close();openCategoryName();};
  modal.querySelector('[data-close]').onclick=close;
  modal.addEventListener('cancel',()=>modal.remove());
  modal.showModal();
 }
 pickerButton.onclick=openCategoryPicker;
 const info=amountInfo(r.recipe),quantityKey=r.recipe.servings!=null?'servings':r.recipe.volume!=null?'volume':'quantity';
 const savedQty=saved?.data?.quantity;form.elements.quantity.value=savedQty??(info?.raw??'');
 const savedUnit=saved?.data?.unit;const normalizedUnit=String(savedUnit??r.recipe.servingUnit??r.recipe.unit??(info?.label==='pers.'?'personnes':info?.label??'personnes')).toLowerCase();
 if([...form.elements.unit.options].some(o=>o.value===normalizedUnit))form.elements.unit.value=normalizedUnit;
 const selectedTags=new Set(Array.isArray(current.tags)?current.tags:(Array.isArray(r.recipe.tags)?r.recipe.tags:[]));
 const builtinGroups={"Casherout":["Bassari","’Halavi","Parvé","Pessah"],"Régime":["Végétarien","Végan"],"Autres":["De saison","Healthy","Rapide","Simple","Sans lait","Sans gluten"]};
 const legacyAliases={"Végé":"Végétarien","Végan":"Végan","Pessa’h":"Pessah"};
 const customStore=()=>readLocal('recipe-custom-tags',{});
 const tagGroups=dialog.querySelector('#recipe-tags-chips');
 const openTagDialog=(group)=>{
  const modal=document.createElement('dialog');modal.className='notes-dialog bayit-tag-dialog';
  modal.innerHTML='<form method="dialog" class="notes-dialog-inner"><h2>Nouveau tag</h2><label>Nom du tag<input maxlength="60" required placeholder="Ex. : Sans œufs"></label><p class="tag-dialog-error" role="alert"></p><div class="notes-dialog-actions"><button type="button" data-cancel>Annuler</button><button type="button" data-create>Créer</button></div></form>';
  document.body.append(modal);const input=modal.querySelector('input');
  const close=()=>{modal.close();modal.remove();};modal.querySelector('[data-cancel]').onclick=close;
  modal.querySelector('[data-create]').onclick=()=>{
   const name=input.value.trim();if(!name){modal.querySelector('.tag-dialog-error').textContent='Indique un nom.';return;}
   const store=customStore();const all=Object.values(builtinGroups).flat().concat(Object.values(store).flat());
   if(all.some(t=>t.toLocaleLowerCase('fr')===name.toLocaleLowerCase('fr'))){modal.querySelector('.tag-dialog-error').textContent='Ce tag existe déjà.';return;}
   store[group]=[...(store[group]||[]),name];writeLocal('recipe-custom-tags',store);selectedTags.add(name);close();drawTags();
  };
  modal.addEventListener('cancel',()=>modal.remove());modal.showModal();input.focus();
 };
 const drawTags=()=>{
  tagGroups.replaceChildren();const custom=customStore();
  const groups={...builtinGroups};
  for(const name of selectedTags){if(!Object.values(groups).flat().includes(name)&&!Object.values(custom).flat().includes(name))groups.Autres=[...groups.Autres,name];}
  for(const [group,defaults] of Object.entries(groups)){
   const section=document.createElement('section');section.className='recipe-tag-group';
   const title=document.createElement('h3');title.textContent=group;section.append(title);
   const row=document.createElement('div');row.className='recipe-tag-row';
   for(const name of [...new Set([...defaults,...(custom[group]||[])])]){
    const chip=document.createElement('button');chip.type='button';chip.className='recipe-tag-chip'+(selectedTags.has(name)?' active':'');chip.textContent=name;chip.setAttribute('aria-pressed',String(selectedTags.has(name)));
    chip.onclick=()=>{selectedTags.has(name)?selectedTags.delete(name):selectedTags.add(name);drawTags();};row.append(chip);
   }
   const plus=document.createElement('button');plus.type='button';plus.className='recipe-tag-icon';plus.textContent='+';plus.setAttribute('aria-label','Ajouter un tag dans '+group);plus.onclick=()=>openTagDialog(group);row.append(plus);
   if((custom[group]||[]).length){
    const trash=document.createElement('button');trash.type='button';trash.className='recipe-tag-icon recipe-tag-trash';trash.textContent='♜';trash.innerHTML='&#128465;';trash.setAttribute('aria-label','Supprimer un tag personnalisé de '+group);
    trash.onclick=()=>{
     const modal=document.createElement('dialog');modal.className='notes-dialog bayit-tag-dialog';
     modal.innerHTML='<div class="notes-dialog-inner"><h2>Supprimer un tag</h2><p>Choisis le tag personnalisé à supprimer de cette liste.</p><div class="tag-delete-list"></div><div class="notes-dialog-actions"><button type="button" data-close>Annuler</button></div></div>';
     document.body.append(modal);const close=()=>{modal.close();modal.remove();};modal.querySelector('[data-close]').onclick=close;
     for(const name of custom[group]){const btn=document.createElement('button');btn.type='button';btn.className='tag-delete-option';btn.innerHTML='<span aria-hidden="true">🗑</span><span>Supprimer « '+html(name)+' »</span>';btn.setAttribute('aria-label','Supprimer le tag '+name);btn.onclick=()=>{if(!confirm('Supprimer le tag « '+name+' » de cette liste ?'))return;const store=customStore();store[group]=(store[group]||[]).filter(t=>t!==name);writeLocal('recipe-custom-tags',store);selectedTags.delete(name);close();drawTags();};modal.querySelector('.tag-delete-list').append(btn);}
     modal.addEventListener('cancel',()=>modal.remove());modal.showModal();
    };row.append(trash);
   }
   section.append(row);tagGroups.append(section);
  }
 };
 drawTags();
 const ingredientBox=dialog.querySelector('#recipe-ingredients');
 const stepsBox=dialog.querySelector('#recipe-steps');
 const variantTabs=dialog.querySelector('#recipe-variant-tabs');
 const nameWrap=dialog.querySelector('#recipe-variant-name-wrap');
 const nameInput=dialog.querySelector('#recipe-variant-name');
 const variantItems=structuredClone(saved?.data?.variants??r.recipe.variants??[]);
 const baseFields={ingredients:listLines(current.ingredients??r.recipe.ingredients).join('\n'),steps:listLines(current.steps??r.recipe.steps).join('\n')};
 let activeVariant='';
 function storeActiveVariant(){
  if(!activeVariant){baseFields.ingredients=ingredientBox.value;baseFields.steps=stepsBox.value;return;}
  const item=variantItems.find(v=>v.id===activeVariant);if(!item)return;
  item.name=nameInput.value.trim()||item.name;
  item.fields=item.fields||{};
  item.fields.ingredients=ingredientBox.value.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
  item.fields.steps=stepsBox.value.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
 }
 function showVariant(id){
  if(id===activeVariant&&variantTabs.childElementCount)return;
  storeActiveVariant();activeVariant=id;
  const item=variantItems.find(v=>v.id===id);
  ingredientBox.value=item?listLines(item.fields?.ingredients??r.recipe.ingredients).join('\n'):baseFields.ingredients;
  stepsBox.value=item?listLines(item.fields?.steps??r.recipe.steps).join('\n'):baseFields.steps;
  nameWrap.hidden=!item;if(item)nameInput.value=item.name||'';
  const addVariantButton=dialog.querySelector('#recipe-variant-add');
  variantTabs.replaceChildren();
  for(const v of [{id:'',name:r.recipe.baseName||'Classique'},...variantItems]){
   const btn=document.createElement('button');btn.type='button';btn.className='recipe-variant-tab'+(v.id===id?' active':'');btn.textContent=v.name;btn.setAttribute('aria-pressed',String(v.id===id));btn.onclick=()=>showVariant(v.id);variantTabs.append(btn);
  }
  if(item){
   const trash=document.createElement('button');trash.type='button';trash.className='recipe-variant-trash';trash.setAttribute('aria-label','Supprimer la variante '+item.name);trash.title='Supprimer '+item.name;
   trash.innerHTML='<svg aria-hidden="true" viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2M5 6l1 14h12l1-14M10 10v7M14 10v7"/></svg>';
   trash.onclick=()=>openVariantDelete();variantTabs.append(trash);
  }
  if(addVariantButton)variantTabs.append(addVariantButton);
 }
 ingredientBox.value=baseFields.ingredients;stepsBox.value=baseFields.steps;showVariant('');
 dialog.querySelector('#recipe-variant-add').onclick=()=>{
  storeActiveVariant();
  document.querySelector('#bayit-variant-create-dialog')?.remove();
  const modal=document.createElement('dialog');
  modal.id='bayit-variant-create-dialog';modal.className='notes-dialog bayit-variant-create-dialog';
  modal.innerHTML='<form method="dialog" class="notes-dialog-inner"><h2>Nouvelle variante</h2><label for="bayit-variant-new-name">Nom de la variante</label><input id="bayit-variant-new-name" type="text" maxlength="80" placeholder="Ex. : Sans lait" autocomplete="off"><p class="bayit-variant-error" role="status"></p><div class="notes-dialog-actions"><button type="button" data-cancel>Annuler</button><button type="button" data-create>Créer</button></div></form>';
  document.body.append(modal);
  const input=modal.querySelector('input');
  const close=()=>{modal.close();modal.remove();};
  modal.querySelector('[data-cancel]').onclick=close;
  modal.addEventListener('cancel',()=>modal.remove());
  const create=()=>{
   const trimmed=input.value.trim();
   if(!trimmed){modal.querySelector('.bayit-variant-error').textContent='Saisis un nom de variante.';input.focus();return;}
   if(variantItems.some(v=>v.name.toLocaleLowerCase('fr')===trimmed.toLocaleLowerCase('fr'))){modal.querySelector('.bayit-variant-error').textContent='Cette variante existe déjà.';return;}
   const id='variant-'+(typeof crypto!=='undefined'&&crypto.randomUUID?crypto.randomUUID():Date.now().toString(36));
   variantItems.push({id,name:trimmed,fields:{ingredients:baseFields.ingredients.split(/\r?\n/).filter(Boolean),steps:baseFields.steps.split(/\r?\n/).filter(Boolean)}});
   close();activeVariant='';showVariant(id);
  };
  modal.querySelector('[data-create]').onclick=create;
  input.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();create();}});
  modal.showModal();
  // Pas de focus automatique : le clavier Android ne s'ouvre que si l'utilisateur touche le champ.
  modal.querySelector('[data-cancel]').focus({preventScroll:true});
 };
 function openVariantDelete(){
  if(!activeVariant)return;
  const chosen=variantItems.find(v=>v.id===activeVariant);if(!chosen)return;
  document.querySelector('#bayit-variant-delete-dialog')?.remove();
  const modal=document.createElement('dialog');
  modal.id='bayit-variant-delete-dialog';modal.className='notes-dialog bayit-variant-create-dialog bayit-variant-delete-dialog';
  modal.innerHTML='<form method="dialog" class="notes-dialog-inner"><h2>Supprimer la variante ?</h2><p class="bayit-variant-delete-message"></p><div class="notes-dialog-actions"><button type="button" data-cancel>Annuler</button><button type="button" data-delete>Supprimer</button></div></form>';
  modal.querySelector('.bayit-variant-delete-message').textContent='La variante « '+chosen.name+' » et ses ingrédients et étapes seront retirés de cette recette. La suppression sera prise en compte lors de l’enregistrement de la recette.';
  document.body.append(modal);
  const close=()=>{modal.close();modal.remove();};
  modal.querySelector('[data-cancel]').onclick=close;
  modal.addEventListener('cancel',()=>modal.remove());
  modal.querySelector('[data-delete]').onclick=()=>{
   const index=variantItems.findIndex(v=>v.id===chosen.id);
   if(index>=0)variantItems.splice(index,1);
   close();
   // Garder l'ancien identifiant le temps que showVariant() détecte un changement.
   // Sinon son garde-fou ignore le rafraîchissement et la pastille reste affichée.
   showVariant('');
  };
  modal.showModal();modal.querySelector('[data-cancel]').focus({preventScroll:true});
 }

 const photoInput=dialog.querySelector('#recipe-photo-input');
 const cropModes=['gallery','cover'];
 const crops=Object.fromEntries(cropModes.map(mode=>[mode,{
  frame:dialog.querySelector(`[data-photo-preview="${mode}"]`),
  slider:dialog.querySelector(`[data-photo-zoom="${mode}"]`),
  output:dialog.querySelector(`[data-zoom-output="${mode}"]`),
  pos:{x:0,y:0},changed:false
 }]));
 let sourceImage=null,sourceURL=null,photoRemoved=false,photoChanged=false;
 function redrawCrop(mode){
  const c=crops[mode];c.output.textContent=Math.round((Number(c.slider.value)-1)*100)+' %';
  if(!sourceImage)return;
  const img=c.frame.querySelector('img')||document.createElement('img');
  img.alt='Aperçu '+(mode==='gallery'?'galerie':'fiche');
  if(img.src!==sourceImage.src)img.src=sourceImage.src;
  const w=c.frame.clientWidth,h=c.frame.clientHeight;
  const scale=Math.max(w/sourceImage.naturalWidth,h/sourceImage.naturalHeight)*Number(c.slider.value);
  const dw=sourceImage.naturalWidth*scale,dh=sourceImage.naturalHeight*scale;
  img.style.width=dw+'px';img.style.height=dh+'px';
  img.style.left=((w-dw)/2+c.pos.x)+'px';img.style.top=((h-dh)/2+c.pos.y)+'px';
  if(!img.isConnected)c.frame.replaceChildren(img);
 }
 function loadPhoto(url,markChanged){
  const img=new Image();
  img.onload=()=>{sourceImage=img;photoRemoved=false;photoChanged=markChanged;
   for(const mode of cropModes){crops[mode].pos={x:0,y:0};crops[mode].slider.value='1';redrawCrop(mode);}
   dialog.querySelector('#recipe-photo-remove').hidden=false;
  };
  img.onerror=()=>console.warn('Impossible de charger l’aperçu photo');
  img.src=url;
 }
 dialog.querySelector('#recipe-photo-sync').onclick=()=>{
  const out=dialog.querySelector('#recipe-photo-sync-status'),btn=dialog.querySelector('#recipe-photo-sync');
  if(!token||Date.now()+30000>=expires){out.textContent='Reconnecte ton compte Google dans Paramètres.';return;}
  const existing=photoRef(r);
  if(existing&&!window.confirm('Cette recette possède déjà une photo Drive. Remplacer sa référence par la nouvelle photo de galerie ? Les anciens fichiers Drive ne seront pas supprimés.')){out.textContent='Synchronisation annulée : photo existante conservée.';return;}
  if(!window.confirm('Envoyer les deux cadrages locaux sur Drive et les associer à cette recette dans Google Sheets ?'))return;
  const cfg=JSON.parse(localStorage.getItem(storageKey)||'{}');
  if(!cfg.client||!cfg.sheet){out.textContent='Configuration Google incomplète.';return;}
  if(!window.google?.accounts?.oauth2){out.textContent='Connexion Google indisponible.';return;}
  btn.disabled=true;out.textContent='Autorisation Google Drive…';
  const client=google.accounts.oauth2.initTokenClient({client_id:cfg.client,scope:'https://www.googleapis.com/auth/drive',include_granted_scopes:false,
   callback:async response=>{if(response.error||!response.access_token){out.textContent='Autorisation refusée.';btn.disabled=false;return;}
    try{await syncTwoRecipePhotos(id,response.access_token,cfg.sheet,out);}
    catch(e){out.textContent='Synchronisation non terminée : '+e.message+' · Photos locales conservées.';}
    finally{btn.disabled=false;}
   },error_callback:e=>{out.textContent='Connexion interrompue : '+(e?.type||'fenêtre fermée');btn.disabled=false;}});
  client.requestAccessToken({prompt:'consent'});
 };
 dialog.querySelector('#recipe-photo-pick').onclick=()=>photoInput.click();
 photoInput.onchange=()=>{
  const file=photoInput.files?.[0];if(!file)return;
  if(!file.type.startsWith('image/')||file.size>15*1024*1024){alert('Choisis une image de moins de 15 Mo.');return;}
  if(sourceURL)URL.revokeObjectURL(sourceURL);
  sourceURL=URL.createObjectURL(file);loadPhoto(sourceURL,true);
 };
 for(const mode of cropModes){
  const c=crops[mode];let start=null;
  c.slider.oninput=()=>{c.changed=true;photoChanged=true;redrawCrop(mode);};
  dialog.querySelector(`[data-photo-reset="${mode}"]`).onclick=()=>{
   c.pos={x:0,y:0};c.slider.value='1';c.changed=true;photoChanged=true;redrawCrop(mode);
  };
  c.frame.addEventListener('pointerdown',e=>{if(!sourceImage)return;start={x:e.clientX,y:e.clientY,ox:c.pos.x,oy:c.pos.y};c.frame.setPointerCapture(e.pointerId);});
  c.frame.addEventListener('pointermove',e=>{if(!start)return;c.pos={x:start.ox+e.clientX-start.x,y:start.oy+e.clientY-start.y};c.changed=true;photoChanged=true;redrawCrop(mode);});
  c.frame.addEventListener('pointerup',()=>start=null);
  c.frame.addEventListener('pointercancel',()=>start=null);
 }
 dialog.querySelector('#recipe-photo-remove').onclick=()=>{
  photoRemoved=true;photoChanged=true;sourceImage=null;
  for(const mode of cropModes)crops[mode].frame.innerHTML='<span>Aucune photo locale</span>';
  dialog.querySelector('#recipe-photo-remove').hidden=true;
 };
 async function deleteLocalPhoto(key){
  const db=await dbOpen();
  await new Promise((resolve,reject)=>{const tx=db.transaction('photos','readwrite');tx.objectStore('photos').delete(key);tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});
  db.close();
 }
 const savePhoto=async()=>{
  if(!photoChanged)return;
  if(photoRemoved){for(const key of [`local-gallery-${id}`,`local-cover-${id}`,`local-${id}`])await deleteLocalPhoto(key);return;}
  if(!sourceImage)return;
  for(const mode of cropModes){
   const c=crops[mode],frame=c.frame,fw=frame.clientWidth,fh=frame.clientHeight;
   const canvas=document.createElement('canvas');
   canvas.width=mode==='gallery'?960:1200;
   canvas.height=mode==='gallery'?540:Math.round(1200/(fw/fh));
   const ctx=canvas.getContext('2d');
   const scale=Math.max(fw/sourceImage.naturalWidth,fh/sourceImage.naturalHeight)*Number(c.slider.value);
   const factor=canvas.width/fw;
   ctx.drawImage(sourceImage,((fw-sourceImage.naturalWidth*scale)/2+c.pos.x)*factor,((fh-sourceImage.naturalHeight*scale)/2+c.pos.y)*factor,sourceImage.naturalWidth*scale*factor,sourceImage.naturalHeight*scale*factor);
   const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.86));
   if(!blob)throw Error('Conversion photo impossible');
   await dbPut('photos',`local-${mode}-${id}`,blob);
  }
  await deleteLocalPhoto(`local-${id}`);
 };
 // Charger la dernière photo locale dans l’éditeur, si elle existe.
 (async()=>{try{
  const blob=await dbGet('photos',`local-gallery-${id}`)||await dbGet('photos',`local-${id}`);
  if(blob instanceof Blob&&!sourceImage){sourceURL=URL.createObjectURL(blob);loadPhoto(sourceURL,false);}
 }catch(_){}})();
  dialog.querySelector('#recipe-cancel').onclick=()=>leaveEditor();
 dialog.querySelector('#recipe-save').onclick=async()=>{
  const title=form.elements.title.value.trim();if(!title){form.elements.title.focus();return;}
  const num=n=>form.elements[n].value===''?null:Number(form.elements[n].value);
  storeActiveVariant();
  const data={title,prep:num('prep'),cook:num('cook'),difficulty:form.elements.difficulty.value.trim(),ingredients:baseFields.ingredients.split(/\r?\n/).map(x=>x.trim()).filter(Boolean),steps:baseFields.steps.split(/\r?\n/).map(x=>x.trim()).filter(Boolean),variants:variantItems,root:rootSelect.value,gallery:gallerySelect.value,quantity:form.elements.quantity.value===''?null:Number(form.elements.quantity.value),unit:form.elements.unit.value,quantityKey,tags:[...selectedTags]};
  const drafts=recipeDrafts();drafts[id]={base:saved?.base||{title:r.title,parent:r.parent,gallery:r.gallery,recipe:structuredClone(r.recipe)},data};writeLocal('recipe-drafts',drafts);
  r.title=data.title;r.parent=data.root;r.gallery=data.gallery;applyRecipeQuantity(r.recipe,data);for(const key of ['prep','cook','difficulty']){if(data[key]===null||data[key]==='')delete r.recipe[key];else r.recipe[key]=data[key];}for(const key of ['ingredients','steps'])r.recipe[key]=Array.isArray(drafts[id].base.recipe[key])?data[key]:data[key].join('\n');r.recipe.tags=data.tags;r.recipe.variants=structuredClone(data.variants);
  try{await savePhoto();}catch(e){alert('La photo n’a pas pu être enregistrée : '+e.message);return;}
  cacheCurrent(JSON.parse(localStorage.getItem(storageKey)||'{}').sheet||'');
  if(sourceURL)URL.revokeObjectURL(sourceURL);
  editorDirty=false;editorScreen=null;route='recipe:'+id;render();window.scrollTo(0,0);
  try{
   const synced=isNew?await syncNewRecipe(id):await syncRecipeEdit(id);
   if(photoChanged&&!photoRemoved){
    const cfg=JSON.parse(localStorage.getItem(storageKey)||'{}');
    if(!synced||!token||Date.now()+30000>=expires){recipeEditStatus('Photo enregistrée sur cet appareil · connexion Google nécessaire pour l’envoyer');}
    else{
     recipeEditStatus('Envoi automatique des deux cadrages sur Google Drive…');
     const feedback={textContent:''};
     try{await syncTwoRecipePhotos(id,token,cfg.sheet,feedback,{automatic:true});recipeEditStatus('Recette et deux photos synchronisées ✓');}
     catch(e){recipeEditStatus('Recette enregistrée · photos conservées localement : '+e.message);}
    }
   }
  }catch(e){console.warn('Synchronisation différée',e);recipeEditStatus('Modifications conservées sur cet appareil · synchronisation en attente');}
 };
 enhanceRecipeSelects(form);updateCreationChrome();dialog.addEventListener('input',()=>{editorDirty=true;});dialog.addEventListener('change',()=>{editorDirty=true;});dialog.querySelector('h2').setAttribute('tabindex','-1');dialog.querySelector('h2').focus({preventScroll:true});
}
async function uploadBayitRecipeBlob(blob,writeToken,name){
 if(!(blob instanceof Blob)||!blob.size)throw Error('Cadrage local manquant');
 const metadata={name,parents:[BAYIT_PHOTO_FOLDER_ID],description:'Bayit PWA TEST50 · photo de recette'};
 const boundary='bayit50_'+Math.random().toString(36).slice(2);
 const body=new Blob(['--'+boundary+'\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n'+JSON.stringify(metadata)+'\r\n--'+boundary+'\r\nContent-Type: image/jpeg\r\n\r\n',blob,'\r\n--'+boundary+'--'],{type:'multipart/related; boundary='+boundary});
 const resp=await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,parents',{method:'POST',headers:{Authorization:'Bearer '+writeToken,'Content-Type':'multipart/related; boundary='+boundary},body,credentials:'omit'});
 if(!resp.ok)throw Error('Envoi Drive '+resp.status);
 const saved=await resp.json();if(!saved.id||!saved.parents?.includes(BAYIT_PHOTO_FOLDER_ID))throw Error('Fichier Drive non confirmé');return saved.id;
}
async function syncTwoRecipePhotos(id,writeToken,sheet,out,options={}){
 const gallery=await dbGet('photos','local-gallery-'+id),cover=await dbGet('photos','local-cover-'+id);
 if(!(gallery instanceof Blob)||!(cover instanceof Blob))throw Error('Enregistre une nouvelle photo et ses deux cadrages avant de synchroniser.');
 out.textContent='Vérification de la recette sur Google Sheets…';
 const base='https://sheets.googleapis.com/v4/spreadsheets/'+encodeURIComponent(sheet)+'/values/';
 const resp=await fetch(base+encodeURIComponent('Pages!A:G'),{headers:{Authorization:'Bearer '+token},cache:'no-store'});
 if(!resp.ok)throw Error('Lecture Sheets '+resp.status);
 const values=(await resp.json()).values||[];
 const i=values.findIndex((v,j)=>j>0&&String(v[0]??'')===id);
 if(i<0)throw Error('Recette introuvable sur Sheets');
 const remote=values[i],r=page(id);
 if(String(remote[3]||'')!==String(r?.image||''))throw Error('Photo modifiée ailleurs : actualise avant de réessayer');
 let recipe;try{recipe=JSON.parse(remote[6]||'{}');}catch(_){throw Error('Données de recette illisibles');}
 out.textContent='Envoi du cadrage galerie…';
 const galleryId=await uploadBayitRecipeBlob(gallery,writeToken,'Bayit - galerie - '+id+'.jpg');
 out.textContent='Envoi du cadrage couverture…';
 const coverId=await uploadBayitRecipeBlob(cover,writeToken,'Bayit - couverture - '+id+'.jpg');
 // Relire avant d’écrire pour réduire le risque d’écraser une modification distante.
 const check=await fetch(base+encodeURIComponent('Pages!D'+(i+1)+':G'+(i+1)),{headers:{Authorization:'Bearer '+token},cache:'no-store'});
 if(!check.ok)throw Error('Relecture Sheets '+check.status);
 const current=(await check.json()).values?.[0]||[];
 if(String(current[0]||'')!==String(remote[3]||'')||String(current[3]||'')!==String(remote[6]||''))throw Error('Recette modifiée entre-temps. Fichiers Drive créés, mais aucune recette modifiée.');
 const next={...recipe,bayitPwaCoverId:coverId};
 out.textContent='Association des photos à la recette…';
 const update=await fetch('https://sheets.googleapis.com/v4/spreadsheets/'+encodeURIComponent(sheet)+'/values:batchUpdate',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({valueInputOption:'RAW',data:[{range:'Pages!D'+(i+1),values:[[galleryId]]},{range:'Pages!G'+(i+1),values:[[JSON.stringify(next)]]}]})});
 if(!update.ok)throw Error('Écriture Sheets '+update.status);
 r.image=galleryId;r.recipe.bayitPwaCoverId=coverId;await dbPut('photos',galleryId,gallery);await dbPut('photos',coverId,cover);cacheCurrent(sheet);clearPhotos();render();
 out.textContent='Deux cadrages synchronisés ✓';if(!options.automatic)alert('Deux cadrages synchronisés ✓\nGalerie et couverture disponibles sur la PWA après actualisation. Bayit original utilise la photo de galerie.');
}
async function syncRecipeEdit(id){
 const draft=recipeDrafts()[id],r=page(id);if(!draft||!r)return;
 const cfg=JSON.parse(localStorage.getItem(storageKey)||'{}');
 if(newCategoryDrafts()[draft.data.gallery]){const ok=await syncNewCategory(draft.data.gallery);if(!ok){recipeEditStatus('Catégorie et recette conservées localement · synchronisation en attente');return false;}}
 if(!token||Date.now()+30000>=expires||!cfg.sheet){recipeEditStatus('Modifications conservées sur cet appareil · synchronisation en attente');return false;}
 try{
  recipeEditStatus('Synchronisation…');
  const base='https://sheets.googleapis.com/v4/spreadsheets/'+encodeURIComponent(cfg.sheet)+'/values/';
  const headers={Authorization:'Bearer '+token};
  const response=await fetch(base+encodeURIComponent('Pages!A:G'),{headers,cache:'no-store'});
  if(!response.ok)throw Error('Lecture Google '+response.status);
  const values=(await response.json()).values||[];
  const i=values.findIndex((v,j)=>j>0&&String(v[0]??'')===id);
  if(i<0)throw Error('Recette introuvable');
  const remote=values[i],remoteRecipe=JSON.parse(remote[6]||'{}');
  const b=draft.base;
  const same=(a,c)=>String(a??'')===String(c??'');
  if(JSON.stringify(remoteRecipe.variants||[])!==JSON.stringify(b.recipe.variants||[])){recipeEditStatus('Conflit : variantes modifiées ailleurs · brouillon conservé');return false;}
  if(JSON.stringify(remoteRecipe.tags||[])!==JSON.stringify(b.recipe.tags||[])){recipeEditStatus('Conflit : tags modifiés ailleurs · brouillon conservé');return false;}
  if(!same(remote[1],b.parent)||!same(remote[5],b.gallery)||!same(remote[2],b.title)||!['prep','cook','difficulty'].every(k=>same(remoteRecipe[k],b.recipe[k]))||!['ingredients','steps'].every(k=>JSON.stringify(listLines(remoteRecipe[k]))===JSON.stringify(listLines(b.recipe[k])))){recipeEditStatus('Conflit : recette modifiée ailleurs · brouillon conservé');return false;}
  const qtyKey=draft.data.quantityKey||'servings';
  // TEST55 : une édition de photo ne doit pas déclencher un conflit sur une quantité absente.
  // Contrôler la quantité distante seulement si l'utilisateur l'a réellement modifiée.
  const normalizedQuantity=v=>v===null||v===undefined||v===''?null:(Number.isFinite(Number(v))?Number(v):String(v));
  const originalQuantity=normalizedQuantity(b.recipe[qtyKey]);
  const editedQuantity=normalizedQuantity(draft.data.quantity);
  const originalUnit=String(b.recipe.servingUnit||'personnes');
  const editedUnit=String(draft.data.unit||'personnes');
  const quantityEdited=editedQuantity!==originalQuantity||editedUnit!==originalUnit;
  if(quantityEdited&&(normalizedQuantity(remoteRecipe[qtyKey])!==originalQuantity||String(remoteRecipe.servingUnit||'personnes')!==originalUnit)){
   recipeEditStatus('Conflit : quantité modifiée ailleurs · brouillon conservé');return false;
  }
  const next={...remoteRecipe};
  if(quantityEdited)applyRecipeQuantity(next,draft.data);
  for(const k of ['prep','cook','difficulty']){const v=draft.data[k];if(v===null||v==='')delete next[k];else next[k]=v;}
  for(const k of ['ingredients','steps'])if(draft.data[k])next[k]=Array.isArray(b.recipe[k])?draft.data[k]:draft.data[k].join('\n');if(draft.data.tags)next.tags=draft.data.tags;if(draft.data.variants)next.variants=draft.data.variants;
  const row=i+1;
  const body={valueInputOption:'RAW',data:[{range:'Pages!B'+row,values:[[draft.data.root||b.parent]]},{range:'Pages!C'+row,values:[[draft.data.title]]},{range:'Pages!F'+row,values:[[draft.data.gallery||b.gallery]]},{range:'Pages!G'+row,values:[[JSON.stringify(next)]]}]};
  const put=await fetch('https://sheets.googleapis.com/v4/spreadsheets/'+encodeURIComponent(cfg.sheet)+'/values:batchUpdate',{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify(body)});
  if(!put.ok)throw Error('Écriture Google '+put.status);
  r.title=draft.data.title;r.parent=draft.data.root||r.parent;r.gallery=draft.data.gallery||r.gallery;r.recipe=next;const all=recipeDrafts();if(JSON.stringify(all[id]?.data)===JSON.stringify(draft.data)){delete all[id];writeLocal('recipe-drafts',all);}cacheCurrent(cfg.sheet);recipeEditStatus('Recette synchronisée ✓');return true;
 }catch(e){recipeEditStatus('Modifications conservées localement · '+e.message);return false;}
}
function recipeEditStatus(message){let e=document.querySelector('[data-recipe-edit-status]');if(!e){const target=document.querySelector('.detail > h1');if(!target)return;e=document.createElement('p');e.className='recipe-edit-status';e.dataset.recipeEditStatus='';target.after(e);}e.textContent=message;}

// TEST57 : parcours de création inspiré du site original, sans redirection.
function openCreateFlow(){createScreen={stage:'type',root:'cuisine'};route='create';render();}
function renderCreatePage(){
 if(!createScreen)createScreen={stage:'type',root:'cuisine'};
 const state=createScreen;
 const isFood=state.root!=='menage';
 let content='';
 if(state.stage==='type')content=`<p class="bayit-create-intro">Que souhaites-tu créer ?</p><button class="bayit-create-option" data-create-type="cuisine"><strong>Recette de cuisine</strong><span>Ajouter une recette à Cuisine</span></button><button class="bayit-create-option" data-create-type="menage"><strong>Produit ménager</strong><span>Ajouter une fiche à Produits ménagers</span></button>`;
 else if(state.stage==='method')content=`<p class="bayit-create-intro">${isFood?'Recette de cuisine':'Produit ménager'}</p><button class="bayit-create-option" data-create-method="manual"><strong>Créer manuellement</strong><span>Renseigner les ingrédients et les étapes</span></button><button class="bayit-create-option" data-create-method="text"><strong>Importer un texte</strong><span>Coller le contenu d’une recette</span></button><button class="bayit-create-option" data-create-method="photos"><strong>Importer des photos</strong><span>Choisir une image pour la fiche</span></button>`;
 else if(state.stage==='text')content=`<h3>Importer un texte</h3><p>Colle ta recette, puis vérifie les champs avant l'enregistrement.</p><textarea id="bayit-import-text" rows="10" placeholder="Titre, ingrédients, étapes…"></textarea><button type="button" class="bayit-create-primary" id="bayit-import-next">Continuer</button>`;
 else content=`<h3>Importer des photos</h3><p>Choisis une photo pour la recette. La reconnaissance du texte n'est pas encore disponible.</p><input id="bayit-create-photo" type="file" accept="image/*">`;
 $('content').innerHTML=`<section id="bayit-create-flow" class="bayit-create-flow bayit-real-page"><div class="bayit-create-inner"><h1>Créer</h1><div id="bayit-create-body">${content}</div></div></section>`;
 $('content').querySelectorAll('[data-create-type]').forEach(b=>b.onclick=()=>{state.root=b.dataset.createType;state.stage='method';history.pushState({bayit:true,to:'create',create:{...state}},'');render();});
 $('content').querySelectorAll('[data-create-method]').forEach(b=>b.onclick=()=>{const m=b.dataset.createMethod;if(m==='manual')createRecipeInPwa(state.root);else{state.stage=m;history.pushState({bayit:true,to:'create',create:{...state}},'');render();}});
 const next=$('bayit-import-next');if(next)next.onclick=()=>{
  const raw=$('bayit-import-text').value.trim();if(!raw){$('bayit-import-text').focus();return;}
  const lines=raw.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);let section='',ing=[],steps=[];
  for(const line of lines.slice(1)){if(/^(ingr[eé]dients?)\s*:?$/i.test(line)){section='ingredients';continue;}if(/^(pr[eé]paration|[eé]tapes?|instructions?)\s*:?$/i.test(line)){section='steps';continue;}if(section==='ingredients')ing.push(line.replace(/^[-•]\s*/,''));else if(section==='steps')steps.push(line.replace(/^\d+[.)]\s*/,''));}
  createRecipeInPwa(state.root,{title:lines[0],ingredients:ing,steps});
 };
 const photo=$('bayit-create-photo');if(photo)photo.onchange=e=>{
  const f=e.target.files?.[0];if(!f)return;createRecipeInPwa(state.root);
  const editor=$('recipe-photo-input');if(editor){const dt=new DataTransfer();dt.items.add(f);editor.files=dt.files;editor.dispatchEvent(new Event('change',{bubbles:true}));}
 };
}
function renderEditPage(){
 const id=route.slice(5);if(editorScreen===id&&$('recipe-edit-dialog'))return;
 editorScreen=id;editRecipe();
}
// TEST56 : ajout directement dans la PWA, sans ouverture du site Apps Script.
function createRecipeInPwa(rootId,initial={}){
 const roots=rows.filter(x=>!x.parent&&!x.recipe);
 const root=roots.find(x=>x.id===(rootId||'cuisine'))||roots[0];
 if(!root){status('Charge d’abord les pages depuis Google Sheets.','error');navigate('settings');return;}
 const id='pwa-'+(crypto.randomUUID?.()||Date.now().toString(36));
 rows.push({id,parent:root.id,title:initial.title||'Nouvelle recette',image:'',order:rows.length,gallery:'',recipe:{servings:2,servingUnit:'personnes',ingredients:initial.ingredients||[],steps:initial.steps||[],tags:[],variants:[],type:root.id==='menage'?'menage':'cuisine'},localNew:true});
 editReturnRoute='create';editorDirty=false;editorScreen=null;route='edit:'+id;
 history.pushState({bayit:true,to:route},'');render();
}
async function syncNewRecipe(id){
 const r=page(id),draft=recipeDrafts()[id];if(!r||!draft)return false;
 const cfg=JSON.parse(localStorage.getItem(storageKey)||'{}');
 if(!token||Date.now()+30000>=expires||!cfg.sheet){recipeEditStatus('Nouvelle recette conservée localement · connecte Google pour la publier');return false;}
 try{
  recipeEditStatus('Création de la recette sur Google Sheets…');
  const base='https://sheets.googleapis.com/v4/spreadsheets/'+encodeURIComponent(cfg.sheet)+'/values/';
  const headers={Authorization:'Bearer '+token};
  const response=await fetch(base+encodeURIComponent('Pages!A:G'),{headers,cache:'no-store'});
  if(!response.ok)throw Error('Lecture Google '+response.status);
  const values=(await response.json()).values||[];
  const existing=values.findIndex((v,i)=>i>0&&String(v[0])===id);
  if(existing<0){
   const url=base+encodeURIComponent('Pages!A:G')+':append?valueInputOption=RAW&insertDataOption=INSERT_ROWS';
   const body={values:[[r.id,r.parent,r.title,r.image||'',r.order||0,r.gallery||'',JSON.stringify(r.recipe)]]};
   const put=await fetch(url,{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify(body)});
   if(!put.ok)throw Error('Création Google '+put.status);
  }
  delete r.localNew;
  const drafts=recipeDrafts();delete drafts[id];writeLocal('recipe-drafts',drafts);
  cacheCurrent(cfg.sheet);recipeEditStatus('Nouvelle recette enregistrée sur Google Sheets ✓');return true;
 }catch(e){recipeEditStatus('Recette conservée localement · '+e.message);return false;}
}
function openOriginal(){const url=($('original-url')?.value||'').trim();try{const u=new URL(url);if(u.protocol==='https:'&&u.hostname==='script.google.com'&&/^\/macros\/s\/[^/]+\/exec\/?$/.test(u.pathname)){window.open(u.href,'_blank','noopener,noreferrer');return;}}catch(_){}route='settings';render();if(token||!$('client').value.trim()||!$('sheet').value.trim()){$('config').hidden=false;$('config').open=true;}status('Ajoute le lien de Bayit original dans les paramètres.');if(!$('config').hidden)$('original-url').focus();alert('Pour ajouter une recette, indique d’abord le lien de Bayit original dans Paramètres, puis enregistre la configuration.');}
function goBack(){if(route==='create'||route.startsWith('edit:')){closeCreationStep();return;}if(history.state?.bayit&&history.length>1){history.back();return;}if(route.startsWith('recipe:'))navigate(page(route.slice(7))?.parent||'home');else navigate('home');}
window.addEventListener('popstate',event=>{
 const target=event.state?.bayit?event.state.to:'home';
 if(route.startsWith('edit:')&&editorDirty&&!window.confirm('Abandonner les modifications non enregistrées ?')){history.pushState({bayit:true,to:route},'');return;}
 editorDirty=false;editorScreen=null;suppressHistory=true;route=target||'home';if(route==='create')createScreen=event.state?.create?{...event.state.create}:{stage:'type',root:'cuisine'};render();window.scrollTo(0,0);suppressHistory=false;
});
$('save').onclick=()=>{if(saveConfig()){disconnect('Configuration enregistrée. Connecte ton compte Google.');$('config').open=false;}};$('connect').onclick=connect;$('reload').onclick=()=>{if(busy){status('Une synchronisation est déjà en cours.');return;}const c=saveConfig();if(!c)return;if(!token||Date.now()+30000>=expires){status('Session Google expirée : reconnexion nécessaire pour actualiser.');connect();return;}status('Actualisation des recettes en cours…');fetchRecipes(c.sheet,generation,false);};$('disconnect').onclick=async()=>{try{localStorage.removeItem('bayit-pwa-auto-connect');}catch(_){}disconnect('Compte déconnecté.');await dbClear().catch(()=>{});rows=[];galleries=[];offlineReady=false;clearPhotos();route='settings';status('Compte déconnecté et données locales effacées.');render();};for(const id of ['client','sheet'])$(id).addEventListener('input',()=>{if(token)disconnect('Configuration modifiée. Reconnecte ton compte Google.');});function closeDrawer(){$('drawer').hidden=true;$('drawer-shade').hidden=true;document.body.classList.remove('drawer-open');}
function toggleDrawer(){const opening=$('drawer').hidden;$('drawer').hidden=!opening;$('drawer-shade').hidden=!opening;document.body.classList.toggle('drawer-open',opening);if(opening)refreshDrawerPages();}
function refreshDrawerPages(){
 const roots=children('').filter(x=>!x.recipe);
 const icon='<svg viewBox="0 0 24 24"><path d="M3 5h18v14H3zM7 9h10M7 13h10"/></svg>';
 const chevron='<svg viewBox="0 0 24 24"><path d="m7 10 5 5 5-5"/></svg>';
 const currentRecipe=route.startsWith('recipe:')?page(route.slice(7)):null;
 const activeGallery=currentRecipe?.gallery||((route!=='home'&&route!=='favorites'&&route!=='settings'&&route!=='search')?category:'');
 const currentRoot=currentRecipe?rootKind(currentRecipe):route;
 $('drawer-pages').innerHTML=roots.map(p=>{
   const subs=galleries.filter(x=>x.parent===p.id).sort((a,b)=>(a.order||0)-(b.order||0));
   const expanded=p.id===currentRoot;
   const nested=subs.map(x=>`<button class="drawer-sub ${activeGallery===x.id?'selected':''}" type="button" data-gallery="${html(x.id)}" data-root="${html(p.id)}" ${activeGallery===x.id?'aria-current="page"':''}>${html(x.title)}</button>`).join('');
   return `<section class="drawer-group"><button class="drawer-group-toggle ${expanded?'selected expanded':''}" type="button" data-drawer-toggle="${html(p.id)}">${icon}<span>${html(p.title)}</span>${chevron}</button><div class="drawer-group-children" data-drawer-children="${html(p.id)}" ${expanded?'':'hidden'}>${nested}</div></section>`;
 }).join('');
 $('drawer-pages').querySelectorAll('[data-drawer-toggle]').forEach(b=>b.onclick=()=>{
   const panel=$('drawer-pages').querySelector('[data-drawer-children="'+CSS.escape(b.dataset.drawerToggle)+'"]');
   if(panel){panel.hidden=!panel.hidden;b.classList.toggle('expanded',!panel.hidden);}
 });
 $('drawer-pages').querySelectorAll('[data-gallery]').forEach(b=>b.onclick=()=>{
   const root=b.dataset.root,gallery=b.dataset.gallery;
   navigate(root);category=gallery;render();
   const chip=document.querySelector('[data-cat="'+CSS.escape(gallery)+'"]');chip?.scrollIntoView({block:'nearest',inline:'center'});
 });
 document.querySelectorAll('#drawer [data-nav]').forEach(b=>b.classList.toggle('selected',b.dataset.nav===currentRoot));
}

document.querySelector('.brand').addEventListener('click',()=>navigate('home'));document.querySelector('.brand').setAttribute('role','button');document.querySelector('.brand').setAttribute('tabindex','0');document.querySelector('.brand').setAttribute('aria-label','Retour à l’accueil');document.querySelector('.brand').addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();navigate('home');}});$('menu').onclick=toggleDrawer;$('close-drawer').onclick=closeDrawer;$('drawer-shade').onclick=closeDrawer;$('drawer-install').onclick=()=>{closeDrawer();if(!$('install').hidden)$('install').click();else{navigate('settings');}};
// Les champs avancés restent cachés tant qu'aucune autorisation Google n'est active.
function refreshConfigAccess(){const ok=!!token||!$('client').value.trim()||!$('sheet').value.trim();$('unlock-config').hidden=!ok;if(!ok){$('config').hidden=true;$('config').open=false;}for(const id of ['client','sheet','original-url','save'])$(id).disabled=!ok;}
$('unlock-config').onclick=()=>{if(!token&&!(!$('client').value.trim()||!$('sheet').value.trim()))return;$('config').hidden=false;$('config').open=true;$('unlock-config').hidden=true;};
$('back').onclick=()=>{if(route==='create'||route.startsWith('edit:')){closeCreationStep();return;}goBack();};$('search-toggle').onclick=()=>{if(route!=='search'){navigate('search');searchOpen=true;}else{searchOpen=!searchOpen;}render();if(searchOpen)$('search').focus();};$('search').oninput=e=>{search=e.target.value;render();const input=$('search');input.focus();input.setSelectionRange(input.value.length,input.value.length);};document.querySelectorAll('[data-nav]').forEach(b=>b.onclick=()=>navigate(b.dataset.nav));document.addEventListener('pointerdown',e=>{if(!$('drawer').hidden&&!$('drawer').contains(e.target)&&!$('menu').contains(e.target))closeDrawer();});loadConfig();render();loadOffline();
// Tentative de reconnexion sans interaction, uniquement après une première connexion réussie.
// Aucun jeton OAuth n'est enregistré : Google décide si une nouvelle autorisation est nécessaire.
if(navigator.onLine&&localStorage.getItem('bayit-pwa-auto-connect')==='yes'){
  let tries=0;
  const autoStart=()=>{
    if(token||busy)return;
    if(window.google?.accounts?.oauth2){connect(true);return;}
    if(++tries<25)setTimeout(autoStart,400);
  };
  autoStart();
}
const updateMode=()=>{$('mode').textContent=matchMedia('(display-mode: standalone)').matches||navigator.standalone===true?'Mode application autonome':'Mode navigateur';};updateMode();matchMedia('(display-mode: standalone)').addEventListener?.('change',updateMode);window.addEventListener('beforeinstallprompt',e=>{e.preventDefault();promptEvent=e;$('install').hidden=false;});$('install').onclick=async()=>{if(!promptEvent)return;const p=promptEvent;promptEvent=null;$('install').hidden=true;await p.prompt();};window.addEventListener('appinstalled',()=>{$('install').hidden=true;updateMode();});// TEST13 : mises à jour PWA sans toucher à la session Google ni aux données.
if('serviceWorker' in navigator){
  let refreshing=false;
  const notice=document.createElement('aside');
  notice.id='update-notice';
  notice.hidden=true;
  notice.setAttribute('role','status');
  notice.innerHTML='<span>Une nouvelle version de Bayit est disponible.</span><button type="button" id="update-now">Mettre à jour</button><button type="button" id="update-later" aria-label="Plus tard">×</button>';
  document.body.appendChild(notice);
  let waitingWorker=null;
  const offerUpdate=worker=>{if(!worker)return;waitingWorker=worker;notice.hidden=false;};
  $('update-now').onclick=()=>{
    if(!waitingWorker)return;
    $('update-now').disabled=true;
    $('update-now').textContent='Mise à jour…';
    waitingWorker.postMessage({type:'SKIP_WAITING'});
  };
  $('update-later').onclick=()=>{notice.hidden=true;};
  navigator.serviceWorker.addEventListener('controllerchange',()=>{
    if(refreshing)return;
    refreshing=true;
    // La page est rechargée uniquement après confirmation explicite.
    window.location.reload();
  });
  navigator.serviceWorker.register('./sw.js',{updateViaCache:'none'}).then(reg=>{
    $('sw-status').textContent='Application installable · TEST17';
    if(reg.waiting&&navigator.serviceWorker.controller)offerUpdate(reg.waiting);
    reg.addEventListener('updatefound',()=>{
      const worker=reg.installing;
      if(!worker)return;
      worker.addEventListener('statechange',()=>{
        if(worker.state==='installed'&&navigator.serviceWorker.controller)offerUpdate(worker);
      });
    });
    const check=()=>{if(navigator.onLine)reg.update().catch(()=>{});};
    window.addEventListener('focus',check);
    document.addEventListener('visibilitychange',()=>{if(!document.hidden)check();});
    // Contrôle périodique léger quand l'application reste ouverte.
    setInterval(check,60*60*1000);
    check();
  }).catch(()=>{$('sw-status').textContent='Installation indisponible.';});
}
// TEST21 — Export explicite, sans écriture sur le fichier Google.
$('backup-export').onclick=()=>{
 if(!rows.length&&!galleries.length){status('Aucune donnée chargée : connecte Google et actualise avant de sauvegarder.','error');return;}
 let sheet='';try{sheet=JSON.parse(localStorage.getItem(storageKey)||'{}').sheet||'';}catch(_){}
 const payload={format:'bayit-pwa-backup',version:1,exportedAt:new Date().toISOString(),sheetId:sheet,source:token?'google-sync-or-cache':'offline-cache',pages:rows,galleries};
 const blob=new Blob([JSON.stringify(payload,null,2)],{type:'application/json;charset=utf-8'});
 const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='Bayit_sauvegarde_'+new Date().toISOString().slice(0,10)+'.json';document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);status('Sauvegarde téléchargée. Conserve le fichier dans un endroit sûr.');
};


// TEST48 : contrôle non destructif du dossier photo de Bayit original.
// Ne transfère, ne modifie et ne supprime aucun fichier.
const BAYIT_PHOTO_FOLDER_ID='1tiwVqHNv1Qew05IOvXooa_7uTuFUOBy6';
async function verifyBayitPhotoFolder(){
 const out=$('drive-folder-result');if(!out)return;
 if(!token||Date.now()+30000>=expires){out.textContent='Connecte ton compte Google pour effectuer la vérification.';return;}
 out.textContent='Vérification du dossier Drive…';
 try{
  const u='https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(BAYIT_PHOTO_FOLDER_ID)+'?fields=id,name,mimeType,capabilities(canAddChildren),trashed';
  const response=await fetch(u,{headers:{Authorization:'Bearer '+token},cache:'no-store',credentials:'omit'});
  if(!response.ok){out.textContent='Dossier non accessible ('+response.status+'). Aucune photo modifiée. Une autorisation supplémentaire pourra être nécessaire.';return;}
  const info=await response.json();
  if(info.trashed||info.mimeType!=='application/vnd.google-apps.folder'){out.textContent='Le dossier indiqué ne correspond pas à un dossier Drive actif.';return;}
  out.textContent='Dossier trouvé : '+info.name+'. '+(info.capabilities?.canAddChildren?'Ton compte peut y ajouter des fichiers.':'L’ajout de photos n’est pas encore autorisé ou n’a pas pu être vérifié.')+' Aucune photo modifiée.';
 }catch(e){out.textContent='Vérification impossible : '+e.message+'. Aucune photo modifiée.';}
}
$('verify-drive-folder')?.addEventListener('click',verifyBayitPhotoFolder);

// TEST49 : photo d'essai, uniquement sur action explicite, sans écriture dans Google Sheets.
// Jeton Drive en écriture demandé séparément de la connexion de lecture habituelle.
let bayitUploadBusy=false;
async function bayitTestUploadPhoto(){
 const out=$('drive-upload-result'),file=$('drive-test-file')?.files?.[0],button=$('drive-test-upload');
 if(!out||bayitUploadBusy)return;
 if(!token||Date.now()+30000>=expires){out.textContent='Connecte d’abord ton compte Google dans Paramètres.';return;}
 if(!file){out.textContent='Choisis d’abord une photo.';return;}
 if(!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>5*1024*1024||!file.size){out.textContent='Choisis une image JPEG, PNG ou WebP de moins de 5 Mo.';return;}
 if(!$('drive-test-confirm')?.checked){out.textContent='Coche la case pour autoriser cet envoi de test.';return;}
 if(!window.google?.accounts?.oauth2){out.textContent='Connexion Google indisponible.';return;}
 const cfg=JSON.parse(localStorage.getItem(storageKey)||'{}');
 if(!cfg.client){out.textContent='Configuration Google introuvable.';return;}
 bayitUploadBusy=true;button.disabled=true;out.textContent='Demande d’autorisation Google Drive…';
 try{
  const writeToken=await new Promise((resolve,reject)=>{
   const client=google.accounts.oauth2.initTokenClient({client_id:cfg.client,scope:'https://www.googleapis.com/auth/drive',include_granted_scopes:false,callback:r=>{if(r.error||!r.access_token)reject(Error(r.error||'Autorisation refusée'));else resolve(r.access_token);},error_callback:e=>reject(Error(e?.type||'Fenêtre Google fermée'))});
   client.requestAccessToken({prompt:'consent'});
  });
  out.textContent='Envoi de la photo de test vers BAYIT - Photos…';
  const metadata={name:'Bayit - TEST49 - '+new Date().toISOString().replace(/[:.]/g,'-')+'.'+(file.type==='image/png'?'png':file.type==='image/webp'?'webp':'jpg'),parents:[BAYIT_PHOTO_FOLDER_ID],description:'Photo de test TEST49. Non liée à une recette.'};
  const boundary='bayit_test49_'+Math.random().toString(36).slice(2);
  const body=new Blob(['--'+boundary+'\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n'+JSON.stringify(metadata)+'\r\n--'+boundary+'\r\nContent-Type: '+file.type+'\r\n\r\n',file,'\r\n--'+boundary+'--'],{type:'multipart/related; boundary='+boundary});
  const response=await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,parents,mimeType',{method:'POST',headers:{Authorization:'Bearer '+writeToken,'Content-Type':'multipart/related; boundary='+boundary},body,credentials:'omit'});
  if(!response.ok){let detail='';try{const data=await response.json();detail=data.error?.message||'';}catch(_){}throw Error('Google Drive '+response.status+(detail?' : '+detail.slice(0,160):''));}
  const saved=await response.json();
  if(!saved.id||!saved.parents?.includes(BAYIT_PHOTO_FOLDER_ID))throw Error('Réponse Drive inattendue : vérifie le dossier avant de continuer.');
  out.textContent='Photo de test envoyée avec succès : « '+saved.name+' ». Aucun lien avec les recettes, aucune image existante remplacée. Tu peux vérifier sa présence dans le dossier BAYIT - Photos.';
  $('drive-test-confirm').checked=false;
 }catch(e){out.textContent='Envoi non effectué ou non confirmé : '+e.message+'. Les recettes sont inchangées.';}
 finally{bayitUploadBusy=false;button.disabled=false;}
}
$('drive-test-upload')?.addEventListener('click',bayitTestUploadPhoto);
