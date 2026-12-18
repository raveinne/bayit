'use strict';
const $=id=>document.getElementById(id);
const scope='https://www.googleapis.com/auth/spreadsheets.readonly';
const storageKey='bayit-pwa-test02-config';
let token=null, expires=0, generation=0, busy=false, promptEvent=null, pending=null;
function status(message,kind=''){$('status').textContent=message;$('status').className='status'+(kind?' '+kind:'');}
function saveConfig(){
  const client=$('client').value.trim(), raw=$('sheet').value.trim();
  const match=raw.match(/^https:\/\/docs\.google\.com\/spreadsheets\/d\/([\w-]+)(?:\/|\?|#|$)/);
  const sheet=match?match[1]:raw;
  if(!/^[A-Za-z0-9._-]+\.apps\.googleusercontent\.com$/.test(client)){
    status('ID client OAuth incorrect. Il doit se terminer par .apps.googleusercontent.com.','error');return null;
  }
  if(!/^[A-Za-z0-9_-]{20,}$/.test(sheet)){status('ID Google Sheets incorrect. Vérifie le lien ou la propriété BAYIT_SHEET_ID.','error');return null;}
  $('sheet').value=sheet;
  try{localStorage.setItem(storageKey,JSON.stringify({client,sheet}));}catch(_){}
  return {client,sheet};
}
function loadConfig(){
  try{
    const c=JSON.parse(localStorage.getItem(storageKey)||'null');
    if(c&&typeof c.client==='string'&&typeof c.sheet==='string'){
      $('client').value=c.client;$('sheet').value=c.sheet;$('config').open=false;
    }
  }catch(_){}
}
function setBusy(next){busy=next;$('connect').disabled=next;$('reload').disabled=next;$('save').disabled=next;$('client').disabled=next;$('sheet').disabled=next;}
function clearResults(){$('results').hidden=true;$('list').replaceChildren();$('count').textContent='';}
function disconnect(message='Compte déconnecté.'){
  generation++;if(pending){pending.abort();pending=null;}token=null;expires=0;setBusy(false);clearResults();
  $('connect').hidden=false;$('disconnect').hidden=true;$('reload').hidden=true;status(message);
}
function connect(){
  if(busy)return;
  const config=saveConfig();if(!config)return;
  if(!window.google?.accounts?.oauth2){status('Connexion Google indisponible. Vérifie Internet puis actualise la page.','error');return;}
  disconnect('Ouverture de la connexion Google…');
  const current=generation;
  setBusy(true);$('disconnect').hidden=false;
  let client;
  try{
    client=google.accounts.oauth2.initTokenClient({
      client_id:config.client,scope,include_granted_scopes:false,
      callback:response=>{
        if(current!==generation)return;
        if(response.error||!response.access_token){disconnect('Connexion Google refusée ou annulée.');return;}
        if(!google.accounts.oauth2.hasGrantedAllScopes(response,scope)){disconnect('Autorisation de lecture non accordée.');return;}
        token=response.access_token;expires=Date.now()+Number(response.expires_in||3600)*1000;
        $('config').open=false;$('connect').hidden=true;$('reload').hidden=false;$('disconnect').hidden=false;
        fetchRecipes(config.sheet,current);
      },
      error_callback:()=>{if(current===generation){disconnect('Fenêtre Google fermée ou bloquée. Réessaie depuis le navigateur si nécessaire.');}}
    });
    client.requestAccessToken({prompt:'select_account'});
  }catch(_){disconnect('Impossible d’ouvrir la connexion Google.');}
}
function appendGroup(label, recipes){
  const block=document.createElement('div'), head=document.createElement('h3');
  head.textContent=label;block.append(head);
  for(const item of recipes){
    const row=document.createElement('div');row.className='recipe';row.textContent=item.title;
    if(item.gallery){const sub=document.createElement('span');sub.textContent=item.gallery;row.append(sub);}
    block.append(row);
  }
  $('list').append(block);
}
function displayRecipes(data){
  const arrays=data.valueRanges||[];
  const p=arrays[0]?.values||[],g=arrays[1]?.values||[];
  const pages=p.slice(1).map(r=>({id:String(r[0]??''),parent:String(r[1]??''),title:String(r[2]??''),gallery:String(r[5]??''),recipe:r[6]}));
  const map=new Map(pages.map(r=>[r.id,r]));
  const galleries=new Map(g.slice(1).map(r=>[String(r[0]??''),String(r[2]??'')]));
  const groups=new Map();let total=0;
  for(const row of pages){
    if(!row.recipe)continue;
    try{if(!JSON.parse(String(row.recipe)))continue;}catch(_){continue;}
    let parent=map.get(row.parent),root=parent,seen=new Set();
    while(root?.parent&&!seen.has(root.id)){seen.add(root.id);const next=map.get(root.parent);if(!next)break;root=next;}
    const name=root?.title||'Autres recettes';
    if(!groups.has(name))groups.set(name,[]);
    groups.get(name).push({title:row.title||'Sans titre',gallery:galleries.get(row.gallery)||''});
    total++;
  }
  $('list').replaceChildren();
  $('count').textContent=total===0?'Aucune recette enregistrée dans ce fichier.':total+' recette'+(total>1?'s':'')+' retrouvée'+(total>1?'s':'');
  for(const [name,recipes] of groups)appendGroup(name,recipes);
  $('results').hidden=false;
}
async function fetchRecipes(sheet,current){
  if(!token||Date.now()+30000>=expires){disconnect('Session Google expirée. Reconnecte-toi pour actualiser.');return;}
  setBusy(true);status('Lecture de tes recettes…');
  const ctrl=new AbortController();pending=ctrl;
  const timer=setTimeout(()=>ctrl.abort(),30000);
  try{
    const query=new URLSearchParams();
    query.append('ranges','Pages!A:G');query.append('ranges','Galeries!A:C');
    query.set('valueRenderOption','UNFORMATTED_VALUE');
    const url='https://sheets.googleapis.com/v4/spreadsheets/'+encodeURIComponent(sheet)+'/values:batchGet?'+query;
    const resp=await fetch(url,{headers:{Authorization:'Bearer '+token},cache:'no-store',signal:ctrl.signal,credentials:'omit'});
    if(current!==generation)return;
    if(resp.status===401){disconnect('Session Google expirée. Reconnecte-toi.');return;}
    if(resp.status===403)throw Error('Accès refusé : vérifie que l’API Google Sheets est activée et que ton compte a accès au fichier.');
    if(resp.status===404)throw Error('Fichier introuvable. Vérifie BAYIT_SHEET_ID et le compte Google choisi.');
    if(resp.status===400)throw Error('Onglets Pages et Galeries introuvables ou fichier incorrect.');
    if(resp.status===429)throw Error('Google limite temporairement les demandes. Réessaie dans un instant.');
    if(!resp.ok)throw Error('Google Sheets indisponible (code '+resp.status+').');
    const data=await resp.json();if(current!==generation)return;
    displayRecipes(data);status('Connexion réussie · données lues sans modification.','success');
  }catch(e){
    if(current!==generation)return;
    clearResults();status(e.name==='AbortError'?'Le chargement a pris trop de temps. Réessaie.':e instanceof TypeError?'Impossible de joindre Google Sheets. Vérifie Internet.':e.message,'error');
  }finally{clearTimeout(timer);if(current===generation){pending=null;setBusy(false);}}
}
$('save').addEventListener('click',()=>{if(saveConfig()){disconnect('Configuration enregistrée. Connecte ton compte Google.');$('config').open=false;}});
$('connect').addEventListener('click',connect);
$('reload').addEventListener('click',()=>{if(!busy){const config=saveConfig();if(config)fetchRecipes(config.sheet,generation);}});
$('disconnect').addEventListener('click',()=>disconnect());
for(const id of ['client','sheet'])$(id).addEventListener('input',()=>{if(token)disconnect('Configuration modifiée. Reconnecte ton compte Google.');});
loadConfig();
const updateMode=()=>{$('mode').textContent=matchMedia('(display-mode: standalone)').matches||navigator.standalone===true?'Mode application autonome':'Mode navigateur';};
updateMode();matchMedia('(display-mode: standalone)').addEventListener?.('change',updateMode);
window.addEventListener('beforeinstallprompt',e=>{e.preventDefault();promptEvent=e;$('install').hidden=false;});
$('install').addEventListener('click',async()=>{if(!promptEvent)return;const p=promptEvent;promptEvent=null;$('install').hidden=true;await p.prompt();});
window.addEventListener('appinstalled',()=>{$('install').hidden=true;updateMode();});
if('serviceWorker'in navigator){navigator.serviceWorker.register('./sw.js').then(()=>navigator.serviceWorker.ready).then(()=>{$('sw-status').textContent='Application installable · TEST02';}).catch(()=>{$('sw-status').textContent='Installation indisponible.';});}
else $('sw-status').textContent='Installation indisponible.';
