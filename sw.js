/* TWF service worker: altijd eerst het netwerk (nieuwste versie), offline terugvallen op cache */
const C='twf-v6';
self.addEventListener('install',e=>self.skipWaiting());
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==C).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{ const r=e.request; if(r.method!=='GET'||new URL(r.url).origin!==location.origin) return;
  const nav=r.mode==='navigate'||/\.html?($|\?)|\/($|\?)/.test(new URL(r.url).pathname+new URL(r.url).search);
  e.respondWith((nav?fetch(r.url,{cache:'no-store',credentials:'same-origin'}):fetch(r)).then(res=>{ if(res&&res.ok&&!/[?&](nocache|v)=/.test(r.url)){ const cp=res.clone(); caches.open(C).then(c=>c.put(r,cp)).catch(()=>{}) } return res }).catch(()=>caches.match(r,{ignoreSearch:true}).then(m=>m||caches.match('./')))) });

/* v12.3: tik op een melding opent TWF; v12.9: weekrapport-melding opent meteen het rapport */
self.addEventListener('notificationclick',e=>{ e.notification.close(); const url=(e.notification.data&&e.notification.data.url)||'./', wr=(url.match(/[?&]wr=([0-9]{4}-W[0-9]{2})/)||[])[1], orion=(url.match(/[?&]orion=(vraag|idee)/)||[])[1];
  e.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(cs=>{ for(const c of cs){ if('focus' in c){ if(wr) c.postMessage({wr}); if(orion) c.postMessage({orion}); return c.focus() } } return self.clients.openWindow(url) })) });

/* v12.5: pushmeldingen van de TWF-server (iPhone op beginscherm, browsers) */
self.addEventListener('push',e=>{ let d={}; try{ d=e.data?e.data.json():{} }catch(x){ d={title:'TWF',body:e.data?e.data.text():''} }
  const msg=[d.title,d.body].filter(Boolean).join(' · ');
  e.waitUntil(self.registration.showNotification('TWF',{body:msg,tag:'twf-'+(d.tag||'x')+'-'+Date.now(),icon:'icon-192.png',badge:'icon-192.png',data:{url:typeof d.url==='string'&&d.url.startsWith('./')?d.url:'./'}})) });
