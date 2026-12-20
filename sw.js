'use strict';
// TEST13 : les fichiers de l'application sont actualisés en priorité depuis le réseau.
const CACHE='bayit-prototype-v21-sauvegarde-securisee';
const FILES=['./','./index.html','./style.css','./app.js','./style.css?v=21','./app.js?v=21','./manifest.webmanifest','./icon-192.png','./icon-512.png','./icon-maskable-512.png','./apple-touch-icon.png'];
const PATHS=new Set(FILES.map(f=>new URL(f,self.registration.scope).href));
self.addEventListener('install',event=>{
  event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(FILES)));
  // Activation immédiate de cette correction pour éviter une ancienne barre de navigation en cache.
  self.skipWaiting();
});
self.addEventListener('message',event=>{
  if(event.data?.type==='SKIP_WAITING')self.skipWaiting();
});
self.addEventListener('activate',event=>{
  event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith('bayit-prototype-')&&k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim()));
});
self.addEventListener('fetch',event=>{
  const request=event.request;
  if(request.method!=='GET'||request.headers.has('authorization')||!PATHS.has(request.url))return;
  event.respondWith((async()=>{
    try{
      const response=await fetch(request,{cache:'no-store'});
      if(response.ok){const cache=await caches.open(CACHE);await cache.put(request,response.clone());}
      return response;
    }catch(_){return (await caches.match(request))||Response.error();}
  })());
});
