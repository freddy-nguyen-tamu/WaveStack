/* Shared native route transition feedback. No network, save or history interception. */
(()=>{
 'use strict';
 if(window.ORNavigation)return;
 const root=document.documentElement,active=new Map();let sequence=0,leaving=null,announcement=null;
 const render=()=>{
  const on=active.size>0;root.classList.toggle('or-route-loading',on);
  if(document.body){
   if(!announcement){announcement=document.createElement('div');announcement.id='or-route-loading-status';announcement.setAttribute('role','status');announcement.setAttribute('aria-live','polite');document.body.append(announcement);}
   announcement.textContent=on?'Loading page…':'';
  }
 };
 function begin(label='Route',timeout=90000){
  const id=++sequence;let ended=false;
  const end=()=>{if(ended)return;ended=true;clearTimeout(active.get(id));active.delete(id);render();};
  active.set(id,setTimeout(()=>{console.warn('OPEN_READER_ROUTE_LOADING_TIMEOUT',label);end();},timeout));render();return end;
 }
 function run(task,label){const end=begin(label);return Promise.resolve().then(task).finally(end);}
 function stopLeaving(){if(leaving){const end=leaving;leaving=null;end();}}
 function depart(){stopLeaving();const end=begin('Document navigation');leaving=end;return end;}
 // Chapter reader documents have their own loader; never cover it from a referring page.
 function isChapterReader(path){return /^\/comics\/[^/]+(?:\/(?:index\.html)?)?$/i.test(path)||/^\/manual-reader-template(?:\/(?:index\.html)?)?$/i.test(path);}
 function route(value){try{const u=new URL(value,location.href);if(isChapterReader(u.pathname))return null;if(u.origin!==location.origin||!/^https?:$/.test(u.protocol))return null;if(u.pathname===location.pathname&&u.search===location.search&&u.hash)return null;if(/\.(?:png|jpe?g|gif|webp|avif|svg|ico|pdf|zip|bin|swf|chd|js|mjs|css|json|mp[34]|wav|woff2?|part)$/i.test(u.pathname))return null;return u;}catch{return null;}}
 function assign(value){if(route(value))depart();try{location.assign(value);}catch(e){stopLeaving();throw e;}}
 function replace(value){if(route(value))depart();try{location.replace(value);}catch(e){stopLeaving();throw e;}}
 window.ORNavigation={begin,run,assign,replace};
 // Show the loading surface on the destination while its trusted shell parses.
 const boot=begin('Document startup');
 if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',()=>{boot();render();},{once:true});else boot();
 // Navigation API observes real cross-document transitions, even from JS or
 // keyboard shortcuts. Never intercept: the browser still owns navigation.
 if(window.navigation?.addEventListener){
  navigation.addEventListener('navigate',e=>{
   if(e.destination.sameDocument||e.hashChange||e.downloadRequest!=null||!route(e.destination.url))return;
   const end=depart();e.signal?.addEventListener('abort',()=>{if(leaving===end)leaving=null;end();},{once:true});
  });
  navigation.addEventListener('navigateerror',stopLeaving);
 }else{
  // Legacy browser fallback: honor modified clicks, downloads, target and
  // application handlers. Explicit assign() covers programmatic route changes.
  window.addEventListener('click',e=>{
   if(e.defaultPrevented||e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;
   const a=e.target instanceof Element?e.target.closest('a[href]'):null;
   if(!a||a.hasAttribute('download')||(a.target&&a.target.toLowerCase()!=='_self')||!route(a.href))return;
   depart();
  });
 }
 // Restored pages must not resurrect a previous loading overlay. Do not clear
 // pending startup/API work on an ordinary first pageshow event.
 window.addEventListener('pagehide',stopLeaving);
 window.addEventListener('pageshow',e=>{if(e.persisted)stopLeaving();});
 // The opaque overlay intercepts pointer hits. Also block activation of old
 // controls by keyboard while a transition is pending, not browser shortcuts.
 document.addEventListener('keydown',e=>{if(e.key==='Escape'&&leaving){stopLeaving();return;}if(active.size&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&['Tab','Enter',' '].includes(e.key))e.preventDefault();},true);
})();
